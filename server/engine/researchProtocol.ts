import crypto from 'node:crypto';
import { z } from 'zod';
import type {
  CouncilSession,
  ProtocolClaimChangeDetail,
  ProtocolDiscoveryRunSummary,
  ProtocolRunDiff,
  ProtocolRunRecord,
  ProtocolRunSnapshot,
  ProtocolSectionDiffItem,
  ProtocolSnapshotClaimItem,
  ProtocolSnapshotEvidenceItem,
  ProtocolSnapshotSectionItem,
  ProtocolVerdictShift,
  ResearchProtocolDateWindow,
  ResearchProtocolManifestEntry,
  ResearchProtocolModelAssignment,
  ResearchProtocolRecord,
  ResearchProtocolSettings,
  ResearchProtocolSpec,
} from '../../src/council/types';
import { getProviderFromModelId } from '../../src/council/modelCapabilities';
import { countMarkdownWords } from '../../src/council/protocol';
import { isAirGapEnabled } from '../airGapGuard';
import {
  getAppSetting,
  getLatestResearchProtocol,
  hasCouncilSessionInDb,
  insertProtocolRun,
  insertResearchProtocol,
  listProtocolRuns,
  updateProtocolRun,
} from '../chatsDb';
import {
  canonicalJsonStringify,
  getDiscoveryQueryLogs,
  listDiscoveryRuns,
  sha256Hex,
  type DiscoveryRunRecord,
} from '../discoveryAuditLog';
import { classifyEpistemicTier } from '../epistemicEngine';
import { redactSecrets } from '../structuredLogger';
import { buildSentenceProvenance } from './claimProvenance';
import { scanTextForPii } from './piiScanner';

export const PROTOCOL_HONESTY_NOTE =
  'LLM outputs are non-deterministic across live API calls and model updates. Re-running a protocol measures empirical drift against the baseline snapshot (sources, citation verdicts, tier mix, cost, latency, and sections) rather than guaranteeing byte-identical prose.';

export const PROTOCOL_SCHEMA_VERSION = '1.0' as const;
export const DEFAULT_SOFTWARE_VERSION = '0.3.0';

const DEFAULT_SYSTEM_PROMPT_TEMPLATE =
  'Council Multi-Agent Research Synthesis Protocol: retrieve grounded primary sources, enforce PRISMA screening and epistemic tiering, synthesize cited chapters with verbatim evidence linkage, and execute adversarial NLI claim verification.';

function normalizeToken(value: string): string {
  return value.trim().toLowerCase();
}

function dedupeStrings(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const clean = String(raw ?? '').trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

function splitCriteriaText(raw: string | undefined | null): string[] {
  if (!raw || !raw.trim()) return [];
  return dedupeStrings(
    raw
      .split(/\r?\n|;/)
      .map((s) => s.replace(/^[-*•\d.)\s]+/, '').trim())
      .filter(Boolean),
  );
}

/**
 * Redacts API keys, bearer tokens, PEM blocks, and PII before persisting or
 * exporting optional prompt templates.
 */
export function redactPromptText(raw: string, maxChars = 4000): string {
  if (!raw || !raw.trim()) return '';
  const secretsStripped = redactSecrets(raw, maxChars);
  try {
    const piiScan = scanTextForPii(secretsStripped, { mode: 'redact' });
    return piiScan.redactedText.slice(0, maxChars);
  } catch {
    return secretsStripped.slice(0, maxChars);
  }
}

export function shouldIncludeRedactedPrompts(explicit?: boolean): boolean {
  if (typeof explicit === 'boolean') return explicit;
  try {
    return getAppSetting<boolean>('protocol.includeRedactedPrompts') === true;
  } catch {
    return false;
  }
}

export function computeProtocolSha256(spec: ResearchProtocolSpec): string {
  return sha256Hex(canonicalJsonStringify(spec));
}

export function loadDiscoveryRunsForCouncil(councilId: string): DiscoveryRunRecord[] {
  const cleanId = councilId.trim();
  if (!cleanId) return [];
  try {
    const all = listDiscoveryRuns(200);
    return all.filter((run) => {
      const cfg = run.config ?? {};
      return typeof cfg.councilId === 'string' && cfg.councilId.trim() === cleanId;
    });
  } catch {
    return [];
  }
}

export function summarizeDiscoveryRunsForCouncil(councilId: string): ProtocolDiscoveryRunSummary[] {
  return loadDiscoveryRunsForCouncil(councilId).map((run) => ({
    runId: run.runId,
    initialPrompt: run.initialPrompt,
    providers: run.providers,
    status: run.status,
    totalQueries: run.totalQueries,
    totalUniquePapers: run.totalUniquePapers,
    replayManifestSha256: run.replayManifestSha256,
    startedAt: run.startedAt,
    completedAt: run.completedAt,
  }));
}

function normalizeDatabaseName(raw: string): string {
  const key = raw.trim().toLowerCase().replace(/[\s_-]+/g, '');
  if (!key) return '';
  if (key.includes('openalex')) return 'openalex';
  if (key.includes('crossref')) return 'crossref';
  if (key.includes('pubmed')) return 'pubmed';
  if (key.includes('europepmc')) return 'europepmc';
  if (key.includes('semanticscholar') || key === 's2') return 'semanticscholar';
  if (key.includes('arxiv')) return 'arxiv';
  if (key.includes('vault') || key.includes('library')) return 'vault';
  if (key.includes('tavily') || key.includes('serper') || key.includes('brave') || key.includes('exa') || key.includes('web') || key.includes('google')) {
    return key.includes('google') ? 'google_search' : key;
  }
  return raw.trim().toLowerCase();
}

function resolveDefaultTemperature(session: CouncilSession): number | null {
  const maybeTemp = (session.modelPolicy as { temperature?: unknown } | undefined)?.temperature;
  if (typeof maybeTemp === 'number' && Number.isFinite(maybeTemp)) return maybeTemp;
  return null;
}

function resolveDefaultMaxHops(session: CouncilSession): number {
  try {
    const val = getAppSetting<number>('discovery.citationGraphDefaultMaxHops');
    if (typeof val === 'number' && Number.isFinite(val) && val >= 0) return Math.floor(val);
  } catch {
    // ignore DB errors in isolated tests
  }
  const mode: string = session.researchMode ?? 'deep';
  return mode === 'fast' ? 1 : mode === 'max_rigor' ? 2 : 1;
}

function resolveRoutingPreset(session: CouncilSession): string {
  const maybePreset = (session.modelPolicy as { routingPreset?: unknown } | undefined)?.routingPreset;
  if (typeof maybePreset === 'string' && maybePreset.trim()) return maybePreset.trim();
  try {
    const val = getAppSetting<string>('routing.preset');
    if (typeof val === 'string' && val.trim()) return val.trim();
  } catch {
    // ignore
  }
  return session.researchMode === 'fast' ? 'fast' : 'balanced';
}

export interface BuildProtocolOptions {
  title?: string;
  includeRedactedPrompts?: boolean;
  systemPromptTemplate?: string;
  researchPromptTemplate?: string;
  dateWindow?: Partial<ResearchProtocolDateWindow>;
  searchStrings?: string[];
  databases?: string[];
  inclusionCriteria?: string[];
  exclusionCriteria?: string[];
  settings?: Partial<ResearchProtocolSettings>;
  softwareVersion?: string;
  discoveryRuns?: DiscoveryRunRecord[];
  executedAt?: string;
}

export function buildProtocolSpecFromSession(
  session: CouncilSession,
  options: BuildProtocolOptions = {},
): ResearchProtocolSpec {
  const executedAt =
    options.executedAt ?? session.report?.updatedAt ?? session.updatedAt ?? new Date().toISOString();
  const discoveryRuns = options.discoveryRuns ?? loadDiscoveryRunsForCouncil(session.id);

  // 1. Exact search strings executed from discovery_query_log + scout activities
  const collectedQueries: string[] = [];
  if (options.searchStrings && options.searchStrings.length > 0) {
    collectedQueries.push(...options.searchStrings);
  } else {
    for (const dRun of discoveryRuns) {
      collectedQueries.push(...(dRun.decomposedSubQueries ?? []));
      try {
        const logs = getDiscoveryQueryLogs(dRun.runId);
        for (const entry of logs) {
          if (entry.subQuery?.trim()) collectedQueries.push(entry.subQuery.trim());
        }
      } catch {
        // ignore missing query logs
      }
    }
    for (const act of session.liveActivities ?? []) {
      if (act.kind === 'search') {
        const q = act.searchQuery || '';
        if (q.trim()) collectedQueries.push(q.trim());
      }
    }
    if (collectedQueries.length === 0 && session.researchBrief?.trim()) {
      collectedQueries.push(session.researchBrief.trim());
    }
  }
  const searchStrings = dedupeStrings(collectedQueries);

  // 2. Enabled databases / search engines
  const collectedDbs: string[] = [];
  if (options.databases && options.databases.length > 0) {
    collectedDbs.push(...options.databases.map(normalizeDatabaseName));
  } else {
    for (const p of session.providerPolicy?.enabledProviders ?? []) {
      collectedDbs.push(normalizeDatabaseName(p));
    }
    for (const dRun of discoveryRuns) {
      for (const p of dRun.providers ?? []) {
        collectedDbs.push(normalizeDatabaseName(p));
      }
    }
    for (const act of session.liveActivities ?? []) {
      if (act.kind === 'search' && act.provider) {
        collectedDbs.push(normalizeDatabaseName(act.provider));
      }
    }
    for (const ev of session.evidence ?? []) {
      if (ev.provider) {
        collectedDbs.push(normalizeDatabaseName(ev.provider));
      }
    }
    const scopedDocIds = (session as CouncilSession & { scopedDocIds?: string[] }).scopedDocIds;
    if ((scopedDocIds?.length ?? 0) > 0) {
      collectedDbs.push('vault');
    }
  }
  const databases = dedupeStrings(collectedDbs).sort();

  // 3. Date window
  let inferredFromDate: string | null = null;
  let inferredToDate: string | null = null;
  for (const dRun of discoveryRuns) {
    const cfg = dRun.config ?? {};
    if (!inferredFromDate && typeof cfg.fromDate === 'string' && cfg.fromDate.trim()) {
      inferredFromDate = cfg.fromDate.trim();
    }
    if (!inferredToDate && typeof cfg.toDate === 'string' && cfg.toDate.trim()) {
      inferredToDate = cfg.toDate.trim();
    }
  }
  const dateWindow: ResearchProtocolDateWindow = {
    fromDate:
      options.dateWindow?.fromDate !== undefined ? options.dateWindow.fromDate : inferredFromDate,
    toDate: options.dateWindow?.toDate !== undefined ? options.dateWindow.toDate : inferredToDate,
    executedAt: options.dateWindow?.executedAt ?? executedAt,
  };

  // 4. Inclusion / Exclusion criteria
  const inclusionCriteria = options.inclusionCriteria
    ? dedupeStrings(options.inclusionCriteria)
    : dedupeStrings([
        ...splitCriteriaText(session.prismaScreening?.inclusionCriteria),
        'Primary or peer-reviewed evidence relevant to the research brief',
      ]);

  const exclusionList = options.exclusionCriteria
    ? [...options.exclusionCriteria]
    : [...splitCriteriaText(session.prismaScreening?.exclusionCriteria)];
  if (session.blockTier4Sources) {
    exclusionList.push('Block Tier-4 unverified or non-scholarly web sources');
  }
  const exclusionCriteria = dedupeStrings(exclusionList);

  // 5. Model assignments & resolved versions
  const routingPreset = options.settings?.routingPreset ?? resolveRoutingPreset(session);
  const models: ResearchProtocolModelAssignment[] = [];
  const seenModels = new Set<string>();
  const pushModel = (entry: ResearchProtocolModelAssignment) => {
    const key = `${entry.role}|${entry.agentName ?? ''}|${entry.provider}|${entry.modelId}`;
    if (seenModels.has(key)) return;
    seenModels.add(key);
    models.push(entry);
  };

  if (session.defaultModel) {
    pushModel({
      role: 'default',
      provider: getProviderFromModelId(session.defaultModel),
      modelId: session.defaultModel,
      resolvedVersion: session.defaultModel,
      routingPreset,
    });
  }
  for (const member of session.members ?? []) {
    if (member.state === 'killed' || !member.model) continue;
    pushModel({
      role: member.role || 'member',
      agentName: member.name,
      provider: getProviderFromModelId(member.model),
      modelId: member.model,
      resolvedVersion: member.model,
      routingPreset,
    });
  }
  for (const rec of session.usageSummary?.recentRecords ?? []) {
    pushModel({
      role: rec.stage || 'execution',
      agentName: rec.agentName,
      provider: rec.provider || getProviderFromModelId(rec.model),
      modelId: rec.model,
      resolvedVersion: rec.model,
      routingPreset,
    });
  }

  // 6. Prompts: SHA-256 always; redacted templates strictly opt-in
  const includeRedactedPrompts = shouldIncludeRedactedPrompts(options.includeRedactedPrompts);
  const rawSystemPrompt = options.systemPromptTemplate ?? DEFAULT_SYSTEM_PROMPT_TEMPLATE;
  const rawResearchPrompt = options.researchPromptTemplate ?? session.researchBrief ?? '';
  const systemPromptSha256 = sha256Hex(rawSystemPrompt);
  const researchPromptSha256 = sha256Hex(rawResearchPrompt);
  const templatesSha256 = sha256Hex(`${systemPromptSha256}:${researchPromptSha256}`);
  const prompts = {
    systemPromptSha256,
    researchPromptSha256,
    templatesSha256,
    includeRedactedPrompts,
    ...(includeRedactedPrompts
      ? {
          systemPromptRedacted: redactPromptText(rawSystemPrompt),
          researchPromptRedacted: redactPromptText(rawResearchPrompt),
        }
      : {}),
  };

  // 7. Settings
  const airGap = (() => {
    try {
      return isAirGapEnabled();
    } catch {
      return false;
    }
  })();

  const settings: ResearchProtocolSettings = {
    researchMode: options.settings?.researchMode ?? session.researchMode ?? 'deep',
    thinkingLevel: options.settings?.thinkingLevel ?? session.defaultThinkingLevel ?? 'HIGH',
    maxHops: options.settings?.maxHops ?? resolveDefaultMaxHops(session),
    compactionRatio: options.settings?.compactionRatio ?? 0.7,
    temperature:
      options.settings?.temperature !== undefined
        ? options.settings.temperature
        : resolveDefaultTemperature(session),
    blockTier4Sources: options.settings?.blockTier4Sources ?? Boolean(session.blockTier4Sources),
    airGapEnabled: options.settings?.airGapEnabled ?? airGap,
    routingPreset,
  };

  const title =
    options.title?.trim() ||
    `${session.report?.title || session.title || session.id} Protocol`.slice(0, 160);

  return {
    schemaVersion: PROTOCOL_SCHEMA_VERSION,
    title,
    searchStrings,
    databases,
    dateWindow,
    inclusionCriteria,
    exclusionCriteria,
    models,
    prompts,
    settings,
    discoveryRunIds: discoveryRuns.map((r) => r.runId),
    honestyNote: PROTOCOL_HONESTY_NOTE,
    softwareVersion: options.softwareVersion ?? DEFAULT_SOFTWARE_VERSION,
  };
}

function normalizeEvidenceKey(item: { doi?: string; url?: string; title?: string; id: string }): string {
  const doi = item.doi?.trim().toLowerCase().replace(/^https?:\/\/(?:dx\.)?doi\.org\//, '');
  if (doi) return `doi:${doi}`;
  if (item.url?.trim()) {
    return `url:${item.url.trim().toLowerCase().replace(/\/+$/, '')}`;
  }
  if (item.title?.trim()) {
    return `title:${item.title.trim().toLowerCase().replace(/\s+/g, ' ')}`;
  }
  return `id:${normalizeToken(item.id)}`;
}

export function buildProtocolRunSnapshot(
  session: CouncilSession,
  protocolRecord: Pick<ResearchProtocolRecord, 'id' | 'version'>,
  options?: { runId?: string | null; latencyMs?: number; capturedAt?: string },
): ProtocolRunSnapshot {
  const capturedAt = options?.capturedAt ?? new Date().toISOString();
  const tierMix: Record<'1' | '2' | '3' | '4', number> = { '1': 0, '2': 0, '3': 0, '4': 0 };
  const evidenceItems: ProtocolSnapshotEvidenceItem[] = (session.evidence ?? []).map((ev) => {
    const tier =
      ev.epistemicTier ??
      classifyEpistemicTier({
        url: ev.url,
        doi: ev.doi,
        venue: ev.venue,
        provider: ev.provider,
        title: ev.title,
        rawSnippet: ev.rawSnippet ?? '',
      }).tier;
    const key = String(tier) as '1' | '2' | '3' | '4';
    tierMix[key] = (tierMix[key] ?? 0) + 1;
    return {
      id: ev.id,
      title: ev.title,
      doi: ev.doi,
      url: ev.url,
      provider: ev.provider,
      epistemicTier: tier,
    };
  });

  const citations = (session.citations ?? []).map((c) => ({
    id: c.id,
    evidenceId: c.evidenceId,
    claimId: c.claimId,
    verdict: c.verdict,
    auditVerdict: c.granularVerdict ?? c.verdict,
  }));

  let claimProvenance: ProtocolSnapshotClaimItem[] = [];
  if (session.report?.markdown?.trim()) {
    try {
      const prov = buildSentenceProvenance(session);
      claimProvenance = prov.sentences.map((c) => ({
        claimId: c.claimId,
        sentenceHash: c.sentenceHash,
        sectionSlug: c.sectionSlug,
        auditVerdict: c.auditVerdict,
        confidence: c.confidence,
        sentenceText: c.sentenceText,
      }));
    } catch {
      claimProvenance = [];
    }
  }

  const reportSections: ProtocolSnapshotSectionItem[] = (session.sections ?? []).map((sec) => ({
    slug: sec.slug,
    title: sec.title,
    wordCount: countMarkdownWords(sec.content || ''),
    sha256: sha256Hex(sec.content || ''),
  }));
  if (reportSections.length === 0 && session.report?.markdown?.trim()) {
    reportSections.push({
      slug: 'manuscript',
      title: session.report.title || session.title || 'Manuscript',
      wordCount: session.report.wordCount || countMarkdownWords(session.report.markdown),
      sha256: sha256Hex(session.report.markdown),
    });
  }

  const totalCostUsd = Number(session.usageSummary?.totalCostUsd ?? 0);
  const totalLatencyMs =
    typeof options?.latencyMs === 'number' && Number.isFinite(options.latencyMs)
      ? Math.max(0, Math.round(options.latencyMs))
      : Math.max(
          0,
          Math.round(
            (session.usageSummary?.recentRecords ?? []).reduce(
              (sum, r) => sum + Number((r as { latencyMs?: number }).latencyMs ?? 0),
              0,
            ),
          ),
        );

  return {
    runId: options?.runId ?? null,
    protocolId: protocolRecord.id,
    protocolVersion: protocolRecord.version,
    capturedAt,
    evidenceItems,
    citations,
    claimProvenance,
    tierMix,
    totalCostUsd,
    totalLatencyMs,
    reportSections,
  };
}

export function computeProtocolRunDiff(
  baselineSnapshot: ProtocolRunSnapshot,
  rerunSnapshot: ProtocolRunSnapshot,
): ProtocolRunDiff {
  // 1. Evidence added/removed/unchanged
  const baseEvMap = new Map<string, ProtocolSnapshotEvidenceItem>();
  for (const item of baselineSnapshot.evidenceItems ?? []) {
    baseEvMap.set(normalizeEvidenceKey(item), item);
  }
  const rerunEvMap = new Map<string, ProtocolSnapshotEvidenceItem>();
  for (const item of rerunSnapshot.evidenceItems ?? []) {
    rerunEvMap.set(normalizeEvidenceKey(item), item);
  }
  const addedEvidence: ProtocolSnapshotEvidenceItem[] = [];
  const removedEvidence: ProtocolSnapshotEvidenceItem[] = [];
  let unchangedCount = 0;

  for (const [key, item] of rerunEvMap) {
    if (baseEvMap.has(key)) unchangedCount += 1;
    else addedEvidence.push(item);
  }
  for (const [key, item] of baseEvMap) {
    if (!rerunEvMap.has(key)) removedEvidence.push(item);
  }

  // 2. Citation verdict shifts
  const baseCitMap = new Map<string, { evidenceId?: string; verdict: string }>();
  for (const cit of baselineSnapshot.citations ?? []) {
    const key = cit.claimId || `${cit.evidenceId}:${cit.id}`;
    baseCitMap.set(key, {
      evidenceId: cit.evidenceId,
      verdict: cit.auditVerdict || cit.verdict,
    });
  }
  const verdictShifts: ProtocolVerdictShift[] = [];
  for (const cit of rerunSnapshot.citations ?? []) {
    const key = cit.claimId || `${cit.evidenceId}:${cit.id}`;
    const prev = baseCitMap.get(key);
    const nextVerdict = cit.auditVerdict || cit.verdict;
    if (prev && prev.verdict !== nextVerdict) {
      verdictShifts.push({
        claimKey: key,
        evidenceId: cit.evidenceId,
        before: prev.verdict,
        after: nextVerdict,
      });
    }
  }

  // 3. Claim provenance changes (reusing buildSentenceProvenance IDs/hashes)
  const baseClaims = new Map<string, ProtocolSnapshotClaimItem>();
  for (const cl of baselineSnapshot.claimProvenance ?? []) {
    baseClaims.set(cl.claimId, cl);
  }
  const rerunClaims = new Map<string, ProtocolSnapshotClaimItem>();
  for (const cl of rerunSnapshot.claimProvenance ?? []) {
    rerunClaims.set(cl.claimId, cl);
  }

  let claimsAdded = 0;
  let claimsRemoved = 0;
  let claimsVerdictChanged = 0;
  let claimsTextChanged = 0;
  const claimDetails: ProtocolClaimChangeDetail[] = [];

  for (const [claimId, next] of rerunClaims) {
    const prev = baseClaims.get(claimId);
    if (!prev) {
      claimsAdded += 1;
      claimDetails.push({
        claimId,
        sectionSlug: next.sectionSlug,
        status: 'added',
        afterVerdict: next.auditVerdict,
        afterText: next.sentenceText,
      });
    } else if (prev.auditVerdict !== next.auditVerdict) {
      claimsVerdictChanged += 1;
      claimDetails.push({
        claimId,
        sectionSlug: next.sectionSlug,
        status: 'verdict_changed',
        beforeVerdict: prev.auditVerdict,
        afterVerdict: next.auditVerdict,
        beforeText: prev.sentenceText,
        afterText: next.sentenceText,
      });
      if (!verdictShifts.some((s) => s.claimKey === claimId)) {
        verdictShifts.push({
          claimKey: claimId,
          before: prev.auditVerdict,
          after: next.auditVerdict,
        });
      }
    } else if (prev.sentenceHash !== next.sentenceHash) {
      claimsTextChanged += 1;
      claimDetails.push({
        claimId,
        sectionSlug: next.sectionSlug,
        status: 'text_changed',
        beforeVerdict: prev.auditVerdict,
        afterVerdict: next.auditVerdict,
        beforeText: prev.sentenceText,
        afterText: next.sentenceText,
      });
    }
  }
  for (const [claimId, prev] of baseClaims) {
    if (!rerunClaims.has(claimId)) {
      claimsRemoved += 1;
      claimDetails.push({
        claimId,
        sectionSlug: prev.sectionSlug,
        status: 'removed',
        beforeVerdict: prev.auditVerdict,
        beforeText: prev.sentenceText,
      });
    }
  }

  // 4. Source tier mix delta
  const tierMixDelta: Record<'1' | '2' | '3' | '4', number> = {
    '1': (rerunSnapshot.tierMix?.['1'] ?? 0) - (baselineSnapshot.tierMix?.['1'] ?? 0),
    '2': (rerunSnapshot.tierMix?.['2'] ?? 0) - (baselineSnapshot.tierMix?.['2'] ?? 0),
    '3': (rerunSnapshot.tierMix?.['3'] ?? 0) - (baselineSnapshot.tierMix?.['3'] ?? 0),
    '4': (rerunSnapshot.tierMix?.['4'] ?? 0) - (baselineSnapshot.tierMix?.['4'] ?? 0),
  };

  // 5. Cost & latency delta
  const costDeltaUsd = Number(
    ((rerunSnapshot.totalCostUsd ?? 0) - (baselineSnapshot.totalCostUsd ?? 0)).toFixed(6),
  );
  const latencyDeltaMs = Math.round(
    (rerunSnapshot.totalLatencyMs ?? 0) - (baselineSnapshot.totalLatencyMs ?? 0),
  );

  // 6. Report sections diff summary
  const baseSecMap = new Map<string, ProtocolSnapshotSectionItem>();
  for (const sec of baselineSnapshot.reportSections ?? []) {
    baseSecMap.set(sec.slug, sec);
  }
  const rerunSecMap = new Map<string, ProtocolSnapshotSectionItem>();
  for (const sec of rerunSnapshot.reportSections ?? []) {
    rerunSecMap.set(sec.slug, sec);
  }
  const sections: ProtocolSectionDiffItem[] = [];
  for (const [slug, next] of rerunSecMap) {
    const prev = baseSecMap.get(slug);
    if (!prev) {
      sections.push({
        slug,
        title: next.title,
        status: 'added',
        wordCountBefore: 0,
        wordCountAfter: next.wordCount,
        wordCountDelta: next.wordCount,
      });
    } else if (prev.sha256 !== next.sha256) {
      sections.push({
        slug,
        title: next.title,
        status: 'modified',
        wordCountBefore: prev.wordCount,
        wordCountAfter: next.wordCount,
        wordCountDelta: next.wordCount - prev.wordCount,
      });
    } else {
      sections.push({
        slug,
        title: next.title,
        status: 'unchanged',
        wordCountBefore: prev.wordCount,
        wordCountAfter: next.wordCount,
        wordCountDelta: 0,
      });
    }
  }
  for (const [slug, prev] of baseSecMap) {
    if (!rerunSecMap.has(slug)) {
      sections.push({
        slug,
        title: prev.title,
        status: 'removed',
        wordCountBefore: prev.wordCount,
        wordCountAfter: 0,
        wordCountDelta: -prev.wordCount,
      });
    }
  }

  return {
    baselineRunId: baselineSnapshot.runId,
    rerunRunId: rerunSnapshot.runId,
    label: 'drift_vs_baseline',
    honestyNote: PROTOCOL_HONESTY_NOTE,
    evidence: {
      added: addedEvidence,
      removed: removedEvidence,
      unchangedCount,
    },
    verdictShifts,
    claimChanges: {
      added: claimsAdded,
      removed: claimsRemoved,
      verdictChanged: claimsVerdictChanged,
      textChanged: claimsTextChanged,
      details: claimDetails.slice(0, 100),
    },
    tierMixDelta,
    costDeltaUsd,
    latencyDeltaMs,
    sections,
  };
}

export function captureResearchProtocol(
  session: CouncilSession,
  options?: BuildProtocolOptions & {
    runId?: string | null;
    captureBaselineRun?: boolean;
    latencyMs?: number;
  },
): { protocol: ResearchProtocolRecord; baselineRun: ProtocolRunRecord | null } {
  const spec = buildProtocolSpecFromSession(session, options);
  const sha = computeProtocolSha256(spec);
  const protocol = insertResearchProtocol({
    councilId: session.id,
    title: spec.title,
    protocol: spec,
    protocolSha256: sha,
  });

  let baselineRun: ProtocolRunRecord | null = null;
  if (options?.captureBaselineRun !== false) {
    const snapshot = buildProtocolRunSnapshot(session, protocol, {
      runId: options?.runId ?? null,
      latencyMs: options?.latencyMs,
    });
    const now = new Date().toISOString();
    baselineRun = insertProtocolRun({
      protocolId: protocol.id,
      councilId: session.id,
      runId: options?.runId ?? null,
      baselineRunId: null,
      status: 'completed',
      snapshot,
      diff: null,
      startedAt: now,
      finishedAt: now,
    });
  }

  return { protocol, baselineRun };
}

export function updateResearchProtocolVersion(
  session: CouncilSession,
  patch: {
    title?: string;
    searchStrings?: string[];
    databases?: string[];
    dateWindow?: Partial<ResearchProtocolDateWindow>;
    inclusionCriteria?: string[];
    exclusionCriteria?: string[];
    settings?: Partial<ResearchProtocolSettings>;
    includeRedactedPrompts?: boolean;
  },
): ResearchProtocolRecord {
  const latest = hasCouncilSessionInDb(session.id)
    ? getLatestResearchProtocol(session.id)
    : null;
  const baseSpec = latest?.protocol ?? buildProtocolSpecFromSession(session);

  const nextSpec: ResearchProtocolSpec = {
    ...baseSpec,
    title: patch.title?.trim() || baseSpec.title,
    searchStrings: patch.searchStrings ? dedupeStrings(patch.searchStrings) : baseSpec.searchStrings,
    databases: patch.databases
      ? dedupeStrings(patch.databases.map(normalizeDatabaseName)).sort()
      : baseSpec.databases,
    dateWindow: {
      fromDate:
        patch.dateWindow?.fromDate !== undefined
          ? patch.dateWindow.fromDate
          : baseSpec.dateWindow.fromDate,
      toDate:
        patch.dateWindow?.toDate !== undefined
          ? patch.dateWindow.toDate
          : baseSpec.dateWindow.toDate,
      executedAt: patch.dateWindow?.executedAt ?? baseSpec.dateWindow.executedAt,
    },
    inclusionCriteria: patch.inclusionCriteria
      ? dedupeStrings(patch.inclusionCriteria)
      : baseSpec.inclusionCriteria,
    exclusionCriteria: patch.exclusionCriteria
      ? dedupeStrings(patch.exclusionCriteria)
      : baseSpec.exclusionCriteria,
    settings: {
      ...baseSpec.settings,
      ...(patch.settings ?? {}),
    },
    prompts:
      typeof patch.includeRedactedPrompts === 'boolean' &&
      patch.includeRedactedPrompts !== baseSpec.prompts.includeRedactedPrompts
        ? (() => {
            const rebuilt = buildProtocolSpecFromSession(session, {
              includeRedactedPrompts: patch.includeRedactedPrompts,
            });
            return rebuilt.prompts;
          })()
        : baseSpec.prompts,
    honestyNote: PROTOCOL_HONESTY_NOTE,
  };

  return insertResearchProtocol({
    councilId: session.id,
    title: nextSpec.title,
    protocol: nextSpec,
    protocolSha256: computeProtocolSha256(nextSpec),
  });
}

export async function executeProtocolRerun(params: {
  session: CouncilSession;
  protocolRecord: ResearchProtocolRecord;
  baselineRunId?: string | null;
  mode?: 'deterministic' | 'live';
  rerunExecutor?: (
    protocol: ResearchProtocolRecord,
  ) => Promise<{ session: CouncilSession; runId?: string | null; latencyMs?: number }> | {
    session: CouncilSession;
    runId?: string | null;
    latencyMs?: number;
  };
}): Promise<{ protocolRun: ProtocolRunRecord; diff: ProtocolRunDiff | null; baselineRun: ProtocolRunRecord | null }> {
  const { session, protocolRecord } = params;
  const existingRuns = listProtocolRuns(session.id);
  const baselineRun = params.baselineRunId
    ? existingRuns.find((r) => r.id === params.baselineRunId || r.runId === params.baselineRunId) ?? null
    : existingRuns.find((r) => r.protocolId === protocolRecord.id && r.status === 'completed') ??
      existingRuns.find((r) => r.status === 'completed') ??
      null;

  const startedAt = new Date().toISOString();
  const initialRunId = `pr-${crypto.randomBytes(5).toString('hex')}`;
  const initialSnapshot = buildProtocolRunSnapshot(session, protocolRecord, {
    runId: initialRunId,
    capturedAt: startedAt,
  });

  const created = insertProtocolRun({
    protocolId: protocolRecord.id,
    councilId: session.id,
    runId: initialRunId,
    baselineRunId: baselineRun?.runId ?? baselineRun?.id ?? null,
    status: 'running',
    snapshot: initialSnapshot,
    diff: null,
    startedAt,
    finishedAt: null,
  });

  if (params.mode === 'live' && !params.rerunExecutor) {
    // Caller tracks asynchronous live run completion separately via updateProtocolRun.
    return { protocolRun: created, diff: null, baselineRun };
  }

  try {
    const startMs = Date.now();
    const outcome = params.rerunExecutor
      ? await params.rerunExecutor(protocolRecord)
      : { session, runId: initialRunId, latencyMs: Date.now() - startMs };
    const effectiveRunId = outcome.runId ?? initialRunId;
    const finishedAt = new Date().toISOString();
    const finalSnapshot = buildProtocolRunSnapshot(outcome.session, protocolRecord, {
      runId: effectiveRunId,
      latencyMs: outcome.latencyMs ?? Date.now() - startMs,
      capturedAt: finishedAt,
    });
    const diff = baselineRun ? computeProtocolRunDiff(baselineRun.snapshot, finalSnapshot) : null;
    const updated =
      updateProtocolRun({
        id: created.id,
        councilId: session.id,
        runId: effectiveRunId,
        status: 'completed',
        snapshot: finalSnapshot,
        diff,
        finishedAt,
      }) ?? created;
    return { protocolRun: updated, diff, baselineRun };
  } catch (err) {
    const updated =
      updateProtocolRun({
        id: created.id,
        councilId: session.id,
        status: 'failed',
        finishedAt: new Date().toISOString(),
      }) ?? created;
    throw Object.assign(err instanceof Error ? err : new Error(String(err)), {
      protocolRun: updated,
    });
  }
}

export function toProtocolManifestEntry(
  record: ResearchProtocolRecord,
): ResearchProtocolManifestEntry {
  return {
    id: record.id,
    version: record.version,
    title: record.title,
    sha256: record.protocolSha256,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    spec: record.protocol,
  };
}

export function formatProtocolSummaryMarkdown(record: ResearchProtocolRecord): string {
  const p = record.protocol;
  const lines: string[] = [
    '## Research Protocol & Reproducibility Appendix',
    '',
    `- **Protocol ID:** \`${record.id}\` (v${record.version})`,
    `- **SHA-256 Digest:** \`${record.protocolSha256}\``,
    `- **Title:** ${record.title}`,
    `- **Captured:** ${record.createdAt}`,
    `- **Software Version:** Council v${p.softwareVersion}`,
    `- **Date Window:** ${p.dateWindow.fromDate || 'unbounded'} to ${p.dateWindow.toDate || 'present'} (executed ${p.dateWindow.executedAt})`,
    `- **Databases:** ${p.databases.length ? p.databases.join(', ') : 'none recorded'}`,
    `- **Settings:** mode=${p.settings.researchMode}, thinking=${p.settings.thinkingLevel}, maxHops=${p.settings.maxHops}, compaction=${p.settings.compactionRatio}, temperature=${p.settings.temperature ?? 'default'}, blockTier4=${p.settings.blockTier4Sources}, airGap=${p.settings.airGapEnabled}`,
    '',
    '### Search Strings',
    ...(p.searchStrings.length
      ? p.searchStrings.map((q) => `- \`${q.replace(/`/g, "'")}\``)
      : ['- None recorded.']),
    '',
    '### Inclusion Criteria',
    ...(p.inclusionCriteria.length
      ? p.inclusionCriteria.map((c) => `- ${c}`)
      : ['- None recorded.']),
    '',
    '### Exclusion Criteria',
    ...(p.exclusionCriteria.length
      ? p.exclusionCriteria.map((c) => `- ${c}`)
      : ['- None recorded.']),
    '',
    '### Models & Role Assignments',
    ...(p.models.length
      ? p.models.map(
          (m) =>
            `- **${m.role}**${m.agentName ? ` (${m.agentName})` : ''}: \`${m.provider}/${m.modelId}\`${m.resolvedVersion && m.resolvedVersion !== m.modelId ? ` (${m.resolvedVersion})` : ''}${m.routingPreset ? ` [${m.routingPreset}]` : ''}`,
        )
      : ['- None recorded.']),
    '',
    '### Prompt Fingerprints',
    `- **System prompt SHA-256:** \`${p.prompts.systemPromptSha256}\``,
    `- **Research prompt SHA-256:** \`${p.prompts.researchPromptSha256}\``,
    `- **Redacted prompt templates included:** ${p.prompts.includeRedactedPrompts ? 'yes (opt-in redacted)' : 'no (hashes only)'}`,
    '',
    `> **Reproducibility Note:** ${p.honestyNote}`,
    '',
  ];
  return `${lines.join('\n')}`;
}

function escapeYamlScalar(value: string): string {
  return JSON.stringify(value);
}

export function serializeProtocolToYaml(record: ResearchProtocolRecord): string {
  const p = record.protocol;
  const lines: string[] = [
    `schemaVersion: ${escapeYamlScalar(p.schemaVersion)}`,
    `protocolId: ${escapeYamlScalar(record.id)}`,
    `version: ${record.version}`,
    `title: ${escapeYamlScalar(record.title)}`,
    `protocolSha256: ${escapeYamlScalar(record.protocolSha256)}`,
    `softwareVersion: ${escapeYamlScalar(p.softwareVersion)}`,
    'dateWindow:',
    `  fromDate: ${p.dateWindow.fromDate ? escapeYamlScalar(p.dateWindow.fromDate) : 'null'}`,
    `  toDate: ${p.dateWindow.toDate ? escapeYamlScalar(p.dateWindow.toDate) : 'null'}`,
    `  executedAt: ${escapeYamlScalar(p.dateWindow.executedAt)}`,
    'databases:',
    ...(p.databases.length ? p.databases.map((d) => `  - ${escapeYamlScalar(d)}`) : ['  []']),
    'searchStrings:',
    ...(p.searchStrings.length ? p.searchStrings.map((q) => `  - ${escapeYamlScalar(q)}`) : ['  []']),
    'inclusionCriteria:',
    ...(p.inclusionCriteria.length
      ? p.inclusionCriteria.map((c) => `  - ${escapeYamlScalar(c)}`)
      : ['  []']),
    'exclusionCriteria:',
    ...(p.exclusionCriteria.length
      ? p.exclusionCriteria.map((c) => `  - ${escapeYamlScalar(c)}`)
      : ['  []']),
    'models:',
    ...(p.models.length
      ? p.models.flatMap((m) => [
          `  - role: ${escapeYamlScalar(m.role)}`,
          ...(m.agentName ? [`    agentName: ${escapeYamlScalar(m.agentName)}`] : []),
          `    provider: ${escapeYamlScalar(m.provider)}`,
          `    modelId: ${escapeYamlScalar(m.modelId)}`,
          `    resolvedVersion: ${m.resolvedVersion ? escapeYamlScalar(m.resolvedVersion) : 'null'}`,
        ])
      : ['  []']),
    'prompts:',
    `  systemPromptSha256: ${escapeYamlScalar(p.prompts.systemPromptSha256)}`,
    `  researchPromptSha256: ${escapeYamlScalar(p.prompts.researchPromptSha256)}`,
    `  includeRedactedPrompts: ${p.prompts.includeRedactedPrompts ? 'true' : 'false'}`,
    'settings:',
    `  researchMode: ${escapeYamlScalar(p.settings.researchMode)}`,
    `  thinkingLevel: ${escapeYamlScalar(p.settings.thinkingLevel)}`,
    `  maxHops: ${p.settings.maxHops}`,
    `  compactionRatio: ${p.settings.compactionRatio}`,
    `  temperature: ${p.settings.temperature === null ? 'null' : p.settings.temperature}`,
    `  blockTier4Sources: ${p.settings.blockTier4Sources ? 'true' : 'false'}`,
    `  airGapEnabled: ${p.settings.airGapEnabled ? 'true' : 'false'}`,
    `honestyNote: ${escapeYamlScalar(p.honestyNote)}`,
    '',
  ];
  return lines.join('\n');
}

const ImportedProtocolYamlSchema = z.object({
  schemaVersion: z.string().min(1),
  title: z.string().min(1),
  softwareVersion: z.string().min(1).optional(),
  dateWindow: z
    .object({
      fromDate: z.string().nullable().optional(),
      toDate: z.string().nullable().optional(),
      executedAt: z.string().min(1).optional(),
    })
    .optional(),
  databases: z.array(z.string()).default([]),
  searchStrings: z.array(z.string()).default([]),
  inclusionCriteria: z.array(z.string()).default([]),
  exclusionCriteria: z.array(z.string()).default([]),
  models: z
    .array(
      z.object({
        role: z.string().min(1),
        agentName: z.string().optional(),
        provider: z.string().min(1),
        modelId: z.string().min(1),
        resolvedVersion: z.string().nullable().optional(),
      }),
    )
    .default([]),
  prompts: z
    .object({
      systemPromptSha256: z.string().optional(),
      researchPromptSha256: z.string().optional(),
      includeRedactedPrompts: z.boolean().optional(),
    })
    .optional(),
  settings: z
    .object({
      researchMode: z.string().optional(),
      thinkingLevel: z.string().optional(),
      maxHops: z.number().optional(),
      compactionRatio: z.number().optional(),
      temperature: z.number().nullable().optional(),
      blockTier4Sources: z.boolean().optional(),
      airGapEnabled: z.boolean().optional(),
    })
    .optional(),
  honestyNote: z.string().optional(),
});

function parseYamlScalar(raw: string): unknown {
  const s = raw.trim();
  if (s === '' || s === 'null' || s === '~') return null;
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (s === '[]') return [];
  if (s === '{}') return {};
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    if (s.startsWith('"')) {
      return JSON.parse(s);
    }
    return s.slice(1, -1).replace(/''/g, "'");
  }
  if (/^-?\d+(?:\.\d+)?$/.test(s)) {
    const n = Number(s);
    if (Number.isFinite(n)) return n;
  }
  return s;
}

/**
 * Strict, zero-dependency parser for Council's `.council.yaml` protocol format.
 * Rejects malformed YAML syntax, tabs, and schema violations cleanly via Zod.
 */
export function parseProtocolFromYaml(yamlText: string): {
  title: string;
  spec: ResearchProtocolSpec;
} {
  if (typeof yamlText !== 'string' || !yamlText.trim()) {
    throw new Error('Malformed .council.yaml: input is empty.');
  }
  const rawLines = yamlText.replace(/\r\n/g, '\n').split('\n');
  const root: Record<string, unknown> = {};
  let currentSection: string | null = null;
  let currentObjectItem: Record<string, unknown> | null = null;

  for (let lineIdx = 0; lineIdx < rawLines.length; lineIdx += 1) {
    const line = rawLines[lineIdx];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (line.startsWith('\t')) {
      throw new Error(`Malformed .council.yaml at line ${lineIdx + 1}: tab indentation is not allowed.`);
    }
    const indent = line.length - line.trimStart().length;

    if (indent === 0) {
      currentObjectItem = null;
      const colonIdx = trimmed.indexOf(':');
      if (colonIdx <= 0) {
        throw new Error(`Malformed .council.yaml at line ${lineIdx + 1}: expected "key: value".`);
      }
      const key = trimmed.slice(0, colonIdx).trim();
      const rest = trimmed.slice(colonIdx + 1).trim();
      if (rest === '') {
        currentSection = key;
        if (!(key in root)) root[key] = {};
      } else {
        currentSection = null;
        root[key] = parseYamlScalar(rest);
      }
      continue;
    }

    if (!currentSection) {
      throw new Error(`Malformed .council.yaml at line ${lineIdx + 1}: unexpected indented line without section.`);
    }

    if (indent === 2 && trimmed === '[]') {
      root[currentSection] = [];
      currentObjectItem = null;
      continue;
    }

    if (indent === 2 && trimmed.startsWith('- ')) {
      if (!Array.isArray(root[currentSection])) {
        root[currentSection] = [];
      }
      const arr = root[currentSection] as unknown[];
      const itemBody = trimmed.slice(2).trim();
      const colonIdx = itemBody.indexOf(':');
      const looksLikeKv =
        colonIdx > 0 &&
        !itemBody.startsWith('"') &&
        !itemBody.startsWith("'") &&
        /^[A-Za-z_][A-Za-z0-9_]*$/.test(itemBody.slice(0, colonIdx).trim());
      if (looksLikeKv) {
        const k = itemBody.slice(0, colonIdx).trim();
        const v = parseYamlScalar(itemBody.slice(colonIdx + 1));
        const obj: Record<string, unknown> = { [k]: v };
        arr.push(obj);
        currentObjectItem = obj;
      } else {
        arr.push(parseYamlScalar(itemBody));
        currentObjectItem = null;
      }
      continue;
    }

    if (indent === 4 && currentObjectItem) {
      const colonIdx = trimmed.indexOf(':');
      if (colonIdx <= 0) {
        throw new Error(`Malformed .council.yaml at line ${lineIdx + 1}: invalid list object property.`);
      }
      const k = trimmed.slice(0, colonIdx).trim();
      const v = parseYamlScalar(trimmed.slice(colonIdx + 1));
      currentObjectItem[k] = v;
      continue;
    }

    if (indent === 2) {
      const colonIdx = trimmed.indexOf(':');
      if (colonIdx <= 0) {
        throw new Error(`Malformed .council.yaml at line ${lineIdx + 1}: expected "key: value".`);
      }
      const k = trimmed.slice(0, colonIdx).trim();
      const v = parseYamlScalar(trimmed.slice(colonIdx + 1));
      if (Array.isArray(root[currentSection]) || typeof root[currentSection] !== 'object' || root[currentSection] === null) {
        root[currentSection] = {};
      }
      (root[currentSection] as Record<string, unknown>)[k] = v;
      currentObjectItem = null;
      continue;
    }

    throw new Error(`Malformed .council.yaml at line ${lineIdx + 1}: unsupported indentation level ${indent}.`);
  }

  const parsed = ImportedProtocolYamlSchema.safeParse(root);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `${i.path.join('.') || 'root'}: ${i.message}`).join('; ');
    throw new Error(`Invalid .council.yaml protocol schema: ${details}`);
  }
  const d = parsed.data;
  const now = new Date().toISOString();
  const researchMode: ResearchProtocolSettings['researchMode'] =
    d.settings?.researchMode === 'fast' ? 'fast' : 'deep';
  const spec: ResearchProtocolSpec = {
    schemaVersion: PROTOCOL_SCHEMA_VERSION,
    title: d.title,
    softwareVersion: d.softwareVersion ?? DEFAULT_SOFTWARE_VERSION,
    searchStrings: dedupeStrings(d.searchStrings),
    databases: dedupeStrings(d.databases),
    dateWindow: {
      fromDate: d.dateWindow?.fromDate ?? null,
      toDate: d.dateWindow?.toDate ?? null,
      executedAt: d.dateWindow?.executedAt ?? now,
    },
    inclusionCriteria: dedupeStrings(d.inclusionCriteria),
    exclusionCriteria: dedupeStrings(d.exclusionCriteria),
    models: d.models.map((m) => ({
      role: m.role,
      ...(m.agentName ? { agentName: m.agentName } : {}),
      provider: m.provider,
      modelId: m.modelId,
      resolvedVersion: m.resolvedVersion ?? m.modelId,
    })),
    prompts: {
      systemPromptSha256: d.prompts?.systemPromptSha256 || sha256Hex(DEFAULT_SYSTEM_PROMPT_TEMPLATE),
      researchPromptSha256: d.prompts?.researchPromptSha256 || sha256Hex(d.title),
      includeRedactedPrompts: Boolean(d.prompts?.includeRedactedPrompts),
    },
    settings: {
      researchMode,
      thinkingLevel: (d.settings?.thinkingLevel as ResearchProtocolSettings['thinkingLevel']) ?? 'MEDIUM',
      maxHops: typeof d.settings?.maxHops === 'number' ? d.settings.maxHops : 1,
      compactionRatio: typeof d.settings?.compactionRatio === 'number' ? d.settings.compactionRatio : 0.7,
      temperature: d.settings?.temperature ?? null,
      blockTier4Sources: Boolean(d.settings?.blockTier4Sources),
      airGapEnabled: Boolean(d.settings?.airGapEnabled),
    },
    discoveryRunIds: [],
    honestyNote: d.honestyNote || PROTOCOL_HONESTY_NOTE,
  };
  return { title: d.title, spec };
}

export function importResearchProtocolFromYaml(
  session: CouncilSession,
  yamlText: string,
): ResearchProtocolRecord {
  const { title, spec } = parseProtocolFromYaml(yamlText);
  const protocolSha256 = sha256Hex(canonicalJsonStringify(spec));
  return insertResearchProtocol({
    councilId: session.id,
    title,
    protocol: spec,
    protocolSha256,
  });
}

export function resolveLatestProtocolSafe(councilId: string): ResearchProtocolRecord | null {
  try {
    if (!hasCouncilSessionInDb(councilId)) return null;
    return getLatestResearchProtocol(councilId);
  } catch {
    return null;
  }
}
