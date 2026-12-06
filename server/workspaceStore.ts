import fs from 'node:fs';
import path from 'node:path';
import type {
  AgentActivityEvent,
  BoardMessage,
  ChatMessage,
  CitationCheck,
  CouncilSession,
  CouncilSummary,
  EvidenceRecord,
  FinalReportDocument,
  ManuscriptSection,
  NarratorView,
} from '../src/council/types';
import { countMarkdownWords, normalizeThinkingLevel, validateSafeSlug } from '../src/council/protocol';

const WORKSPACES_ROOT = path.resolve(process.cwd(), '.council-workspaces');
const DEFAULT_PREFS_PATH = path.join(WORKSPACES_ROOT, 'default_prefs.md');

export function ensureRootDir(): void {
  fs.mkdirSync(WORKSPACES_ROOT, { recursive: true });
}

export function resolveSafeChildPath(baseDir: string, ...segments: string[]): string {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, ...segments);
  if (resolvedTarget !== resolvedBase && !resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error(`Path traversal rejected: ${segments.join('/')}`);
  }
  return resolvedTarget;
}

let atomicWriteSeq = 0;

export function atomicWriteFile(filePath: string, content: string): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  atomicWriteSeq = (atomicWriteSeq + 1) % 1_000_000;
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${atomicWriteSeq}.tmp`;
  fs.writeFileSync(tmpPath, content, 'utf8');
  try {
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;

    if (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES') {
      try {
        fs.writeFileSync(filePath, content, 'utf8');
      } finally {
        try {
          fs.unlinkSync(tmpPath);
        } catch {

        }
      }
      return;
    }
    try {
      fs.unlinkSync(tmpPath);
    } catch {

    }
    throw err;
  }
}

export function getCouncilDir(councilId: string): string {
  const safeId = validateSafeSlug(councilId);
  if (!safeId) {
    throw new Error(`Invalid council id: ${councilId}`);
  }
  return resolveSafeChildPath(WORKSPACES_ROOT, safeId);
}

export function saveDefaultPrefs(prefs: string[]): void {
  ensureRootDir();
  const body = prefs.map((line) => `- ${line}`).join('\n') + (prefs.length ? '\n' : '');
  atomicWriteFile(DEFAULT_PREFS_PATH, body);
}

export function loadDefaultPrefs(): string[] {
  if (!fs.existsSync(DEFAULT_PREFS_PATH)) return [];
  return fs
    .readFileSync(DEFAULT_PREFS_PATH, 'utf8')
    .split('\n')
    .map((line) => line.replace(/^-\s*/, '').trim())
    .filter(Boolean);
}

export function saveCouncilSession(session: CouncilSession): void {
  ensureRootDir();
  const dir = getCouncilDir(session.id);
  const sectionsDir = resolveSafeChildPath(dir, 'sections');
  fs.mkdirSync(sectionsDir, { recursive: true });

  for (const section of session.sections) {
    const safeSlug = validateSafeSlug(section.slug);
    if (!safeSlug) continue;
    const secPath = resolveSafeChildPath(sectionsDir, `${safeSlug}.md`);
    atomicWriteFile(secPath, section.content);
  }

  const jsonl = session.board.map((m) => JSON.stringify(m)).join('\n') + (session.board.length ? '\n' : '');
  atomicWriteFile(resolveSafeChildPath(dir, 'board.jsonl'), jsonl);

  atomicWriteFile(resolveSafeChildPath(dir, 'view.json'), JSON.stringify(session.view, null, 2));

  const prefsBody = session.prefs.map((p) => `- ${p}`).join('\n') + (session.prefs.length ? '\n' : '');
  atomicWriteFile(resolveSafeChildPath(dir, 'prefs.md'), prefsBody);

  atomicWriteFile(resolveSafeChildPath(dir, 'evidence.json'), JSON.stringify(session.evidence, null, 2));
  atomicWriteFile(resolveSafeChildPath(dir, 'citations.json'), JSON.stringify(session.citations, null, 2));
  atomicWriteFile(resolveSafeChildPath(dir, 'chat.json'), JSON.stringify(session.chat ?? [], null, 2));
  const cappedActivities = (session.liveActivities ?? []).slice(-80);
  atomicWriteFile(resolveSafeChildPath(dir, 'activities.json'), JSON.stringify(cappedActivities, null, 2));
  atomicWriteFile(resolveSafeChildPath(dir, 'report.md'), session.report?.markdown ?? '');

  const statePayload = {
    id: session.id,
    title: session.title,
    researchBrief: session.researchBrief,
    status: session.status,
    orchestrationStage: session.orchestrationStage ?? 'done',
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    defaultModel: session.defaultModel,
    defaultThinkingLevel: session.defaultThinkingLevel ?? 'HIGH',
    researchMode: session.researchMode ?? 'deep',
    boardSeq: session.boardSeq,
    channels: session.channels,
    members: session.members,
    sectionsMeta: session.sections.map(({ content: _c, ...meta }) => meta),
    reportMeta: {
      title: session.report?.title ?? session.title,
      updatedAt: session.report?.updatedAt ?? session.updatedAt,
      revision: session.report?.revision ?? 1,
      wordCount: session.report?.wordCount ?? countMarkdownWords(session.report?.markdown ?? ''),
      editedByUser: Boolean(session.report?.editedByUser),
    },
    monitor: session.monitor,
    providerPolicy: session.providerPolicy,
    ...(session.modelPolicy ? { modelPolicy: session.modelPolicy } : {}),
    ...(session.lastFailedPrompt ? { lastFailedPrompt: session.lastFailedPrompt } : {}),
  };
  atomicWriteFile(resolveSafeChildPath(dir, 'state.json'), JSON.stringify(statePayload, null, 2));

  if (session.extractionMatrix) {
    atomicWriteFile(
      resolveSafeChildPath(dir, 'matrix.json'),
      JSON.stringify(session.extractionMatrix, null, 2),
    );
  }
  if (session.stormRoundtable) {
    atomicWriteFile(
      resolveSafeChildPath(dir, 'storm.json'),
      JSON.stringify(session.stormRoundtable, null, 2),
    );
  }
}

const pendingSaveTimers = new Map<string, NodeJS.Timeout>();
const pendingSaveSessions = new Map<string, CouncilSession>();

export function scheduleCouncilSessionSave(
  session: CouncilSession,
  options?: { immediate?: boolean },
): void {
  const existing = pendingSaveTimers.get(session.id);
  if (existing) {
    clearTimeout(existing);
    pendingSaveTimers.delete(session.id);
  }

  const isTerminal =
    options?.immediate ||
    session.orchestrationStage === 'done' ||
    session.orchestrationStage === 'stopped' ||
    session.orchestrationStage === 'error' ||
    session.orchestrationStage === 'idle';

  if (isTerminal) {
    pendingSaveSessions.delete(session.id);
    saveCouncilSession(session);
    return;
  }

  pendingSaveSessions.set(session.id, session);
  const timer = setTimeout(() => {
    pendingSaveTimers.delete(session.id);
    const latest = pendingSaveSessions.get(session.id);
    pendingSaveSessions.delete(session.id);
    if (latest) {
      try {
        saveCouncilSession(latest);
      } catch (err) {
        console.error(`Deferred workspace save failed for ${session.id}:`, err);
      }
    }
  }, 450);
  pendingSaveTimers.set(session.id, timer);
}

export function flushAllPendingSaves(): number {
  let flushed = 0;
  for (const timer of pendingSaveTimers.values()) {
    clearTimeout(timer);
  }
  pendingSaveTimers.clear();
  for (const session of pendingSaveSessions.values()) {
    try {
      saveCouncilSession(session);
      flushed += 1;
    } catch (err) {
      console.error(`Shutdown workspace save failed for ${session.id}:`, err);
    }
  }
  pendingSaveSessions.clear();
  return flushed;
}

export function loadCouncilSession(councilId: string): CouncilSession | null {
  ensureRootDir();
  let dir: string;
  try {
    dir = getCouncilDir(councilId);
  } catch {
    return null;
  }
  const statePath = resolveSafeChildPath(dir, 'state.json');
  if (!fs.existsSync(statePath)) return null;

  try {
    const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    const boardPath = resolveSafeChildPath(dir, 'board.jsonl');
    const board: BoardMessage[] = fs.existsSync(boardPath)
      ? fs
          .readFileSync(boardPath, 'utf8')
          .split('\n')
          .filter((l) => l.trim().length > 0)
          .map((l) => JSON.parse(l) as BoardMessage)
      : [];

    const viewPath = resolveSafeChildPath(dir, 'view.json');
    const view: NarratorView = JSON.parse(fs.readFileSync(viewPath, 'utf8'));

    const evidencePath = resolveSafeChildPath(dir, 'evidence.json');
    const evidence: EvidenceRecord[] = fs.existsSync(evidencePath)
      ? JSON.parse(fs.readFileSync(evidencePath, 'utf8'))
      : [];

    const citationsPath = resolveSafeChildPath(dir, 'citations.json');
    const citations: CitationCheck[] = fs.existsSync(citationsPath)
      ? JSON.parse(fs.readFileSync(citationsPath, 'utf8'))
      : [];

    const prefsPath = resolveSafeChildPath(dir, 'prefs.md');
    const prefs: string[] = fs.existsSync(prefsPath)
      ? fs
          .readFileSync(prefsPath, 'utf8')
          .split('\n')
          .map((l) => l.replace(/^-\s*/, '').trim())
          .filter(Boolean)
      : [];

    const sectionsDir = resolveSafeChildPath(dir, 'sections');
    const sections: ManuscriptSection[] = (state.sectionsMeta ?? []).map(
      (meta: Omit<ManuscriptSection, 'content'>) => {
        const safeSlug = validateSafeSlug(meta.slug) ?? 'untitled';
        const secPath = resolveSafeChildPath(sectionsDir, `${safeSlug}.md`);
        const content = fs.existsSync(secPath) ? fs.readFileSync(secPath, 'utf8') : '';
        return { ...meta, content };
      },
    );

    const chatPath = resolveSafeChildPath(dir, 'chat.json');
    const chat: ChatMessage[] = fs.existsSync(chatPath)
      ? JSON.parse(fs.readFileSync(chatPath, 'utf8'))
      : [];

    const activitiesPath = resolveSafeChildPath(dir, 'activities.json');
    const liveActivities: AgentActivityEvent[] = fs.existsSync(activitiesPath)
      ? (JSON.parse(fs.readFileSync(activitiesPath, 'utf8')) as AgentActivityEvent[]).slice(-80)
      : [];

    const reportPath = resolveSafeChildPath(dir, 'report.md');
    let reportMarkdown = fs.existsSync(reportPath) ? fs.readFileSync(reportPath, 'utf8') : '';
    if (!reportMarkdown && sections.length > 0) {
      const ordered = [...sections].sort((a, b) => a.order - b.order);
      reportMarkdown = `# ${state.title}\n\n${ordered.map((s) => s.content.trim()).join('\n\n')}\n`;
    }
    const report: FinalReportDocument = {
      title: state.reportMeta?.title ?? state.title,
      markdown: reportMarkdown,
      updatedAt: state.reportMeta?.updatedAt ?? state.updatedAt,
      revision: state.reportMeta?.revision ?? 1,
      wordCount: countMarkdownWords(reportMarkdown),
      editedByUser: Boolean(state.reportMeta?.editedByUser),
    };

    const defaultModel = state.defaultModel || 'gemini-4-hydrogen';

    const matrixPath = resolveSafeChildPath(dir, 'matrix.json');
    const extractionMatrix = fs.existsSync(matrixPath)
      ? JSON.parse(fs.readFileSync(matrixPath, 'utf8'))
      : undefined;

    const stormPath = resolveSafeChildPath(dir, 'storm.json');
    const stormRoundtable = fs.existsSync(stormPath)
      ? JSON.parse(fs.readFileSync(stormPath, 'utf8'))
      : undefined;

    return {
      id: state.id,
      title: state.title,
      researchBrief: state.researchBrief,
      status: state.status,
      orchestrationStage: state.orchestrationStage ?? (reportMarkdown ? 'done' : 'idle'),
      createdAt: state.createdAt,
      updatedAt: state.updatedAt,
      defaultModel,
      defaultThinkingLevel: normalizeThinkingLevel(defaultModel, state.defaultThinkingLevel),
      researchMode: state.researchMode === 'fast' ? 'fast' : 'deep',
      boardSeq: state.boardSeq,
      channels: state.channels ?? [],
      members: state.members ?? [],
      board,
      sections,
      evidence,
      citations,
      chat,
      liveActivities,
      report,
      extractionMatrix,
      stormRoundtable,
      view,
      prefs,
      monitor: state.monitor,
      providerPolicy: state.providerPolicy,
      ...(state.modelPolicy ? { modelPolicy: state.modelPolicy } : {}),
      ...(typeof state.lastFailedPrompt === 'string' && state.lastFailedPrompt.trim()
        ? { lastFailedPrompt: state.lastFailedPrompt }
        : {}),
    };
  } catch (err) {
    console.error(`Failed to load council ${councilId}:`, err);
    return null;
  }
}

export function listCouncilSummaries(): CouncilSummary[] {
  ensureRootDir();
  const entries = fs.readdirSync(WORKSPACES_ROOT, { withFileTypes: true });
  const summaries: CouncilSummary[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const session = loadCouncilSession(entry.name);
    if (!session) continue;
    summaries.push({
      id: session.id,
      title: session.title,
      status: session.status,
      orchestrationStage: session.orchestrationStage,
      updatedAt: session.updatedAt,
      memberCount: session.members.filter((m) => m.state !== 'killed').length,
      boardSeq: session.boardSeq,
      sectionCount: session.sections.length,
      wordCount: session.report.wordCount,
      verifiedCitations: session.citations.filter((c) => c.verdict === 'verified').length,
      totalCitations: session.citations.length,
    });
  }

  return summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function deleteCouncilWorkspace(councilId: string): boolean {
  const dir = getCouncilDir(councilId);
  if (!fs.existsSync(dir)) return false;
  fs.rmSync(dir, { recursive: true, force: true });
  return true;
}

export function ensureSeedCouncil(): CouncilSession {
  const existing = loadCouncilSession('ai-grid-2026');
  const existingCoord = existing?.members.find((m) => m.name === 'coordinator');
  const hasRichSubAgentTurns = Boolean(
    existingCoord?.conversation.some((entry) => entry.kind === 'model_selection'),
  );
  const buildSeedMatrixAndStorm = (evList: EvidenceRecord[]) => {
    const validIds = new Set(evList.map((e) => e.id));
    const seedMatrix: import('../src/council/types').EvidenceExtractionMatrix = {
      generatedAt: '2026-12-03T09:22:00.000Z',
      model: 'gemini-4-hydrogen',
      columns: [
        {
          id: 'methodology',
          label: 'Methodology & Scope',
          description: 'Institutional dataset, grid queue registry, or regulatory licensing scope.',
        },
        {
          id: 'primary_metric',
          label: 'Primary Quantitative Finding',
          description: 'Headline TWh demand, queue wait time, MW capacity, or commissioning year.',
        },
        {
          id: 'key_mechanism',
          label: 'Core Mechanism / Constraint',
          description: 'Primary physical, regulatory, or operational bottleneck identified.',
        },
        {
          id: 'limitations',
          label: 'Limitations & Caveats',
          description: 'Geographic scope, scenario sensitivity, or FOAK execution caveats.',
        },
      ],
      rows: evList.slice(0, 10).map((ev) => {
        const snippet = (ev.rawSnippet || '').trim();
        const cleanQuote =
          snippet.length <= 260
            ? snippet
            : `${snippet.slice(0, 260).replace(/\s+\S*$/, '').replace(/[,;:\-–—]+$/, '')}…`;
        const fact0 = ev.extractedFacts?.[0] || cleanQuote;
        const fact1 = ev.extractedFacts?.[1] || cleanQuote;
        return {
          evidenceId: ev.id,
          cells: {
            methodology: {
              value: ev.venue
                ? `${ev.venue}${ev.publicationYear ? ` (${ev.publicationYear})` : ''}`
                : `${ev.publishedDate || '2026'} institutional/technical release via ${ev.provider}`,
              confidence: 'high',
            },
            primary_metric: {
              value: fact0.slice(0, 180),
              quote: cleanQuote,
              confidence: 'high',
            },
            key_mechanism: {
              value: fact1.slice(0, 180),
              quote: cleanQuote,
              confidence: 'medium',
            },
            limitations: {
              value:
                ev.id === 'ev-5'
                  ? 'U.S. NRC 10 CFR Part 50/52 jurisdiction only; does not generalize directly to EU national regulators'
                  : 'Scenario-dependent on hyperscaler capex cadence and regional tariff reforms',
              confidence: 'medium',
            },
          },
        };
      }),
    };

    const seedStorm: import('../src/council/types').StormRoundtableData = {
      generatedAt: '2026-12-03T09:21:00.000Z',
      personas: [
        {
          id: 'persona-physics-eng',
          personaName: 'Dr. Astrid Lindholm',
          disciplineLens: 'Systems Engineering & Physical Bottlenecks',
          model: 'gemini-4-hydrogen',
          coreThesisChallenge:
            'Workload shifting reduces 100-hour substation peaks, yet training clusters still require >88% utilization and transformer lead times remain 36–48 months.',
          keyCritiques: [
            {
              point:
                'Large power transformer (LPT) and HV circuit-breaker manufacturing bottlenecks are underweighted relative to administrative queue delays.',
              severity: 'high',
              citedEvidenceIds: ['ev-2', 'ev-3'].filter((id) => validIds.has(id)),
            },
            {
              point:
                'Grid-interactive flexibility works best for batch inference and checkpointed pre-training, not synchronous latency-critical serving.',
              severity: 'medium',
              citedEvidenceIds: ['ev-4'].filter((id) => validIds.has(id)),
            },
          ],
          probingQuestions: [
            'What fraction of 2026–2029 hyperscale AI load is genuinely deferrable during multi-day winter Dunkelflaute events?',
            'How do HV transformer delivery delays constrain even fast-tracked ERCOT connect-and-manage projects?',
          ],
          recommendedQueries: ['high voltage transformer lead time AI data center 2026 NERC'],
        },
        {
          id: 'persona-unit-econ',
          personaName: 'Dr. David Okafor',
          disciplineLens: 'Capital Economics & First-of-a-Kind Cost Risk',
          model: 'gemini-3.1-flash-lite',
          coreThesisChallenge:
            'FOAK SMR levelized costs historically escalate 1.8x–2.4x above early vendor targets, making brownfield nuclear restarts and gas+CCS far more bankable before 2032.',
          keyCritiques: [
            {
              point:
                'Vendor SMR timelines omit FOAK financing spreads and HALEU fuel enrichment supply constraints.',
              severity: 'high',
              citedEvidenceIds: ['ev-5', 'ev-9'].filter((id) => validIds.has(id)),
            },
            {
              point:
                'IEA High-Demand (1,210 TWh) vs. Base Case (945 TWh) implies a >$180B capex spread in transmission upgrades.',
              severity: 'medium',
              citedEvidenceIds: ['ev-1', 'ev-6'].filter((id) => validIds.has(id)),
            },
          ],
          probingQuestions: [
            'What PPA strike price ($/MWh) clears FOAK SMR debt financing without sovereign loan guarantees?',
          ],
          recommendedQueries: ['SMR FOAK LCOE cost overrun HALEU supply chain 2026'],
        },
        {
          id: 'persona-policy',
          personaName: 'Dr. Claire Beaumont',
          disciplineLens: 'Regulatory Licensing & Geopolitical Constraints',
          model: 'gemini-2.5-flash',
          coreThesisChallenge:
            'U.S. NRC Part 50/52 schedules cannot be extrapolated to fragmented EU member-state nuclear licensing or FERC co-located load tariff disputes.',
          keyCritiques: [
            {
              point:
                'Co-located behind-the-meter nuclear PPAs face active FERC transmission cost-shifting challenges in PJM.',
              severity: 'high',
              citedEvidenceIds: ['ev-2', 'ev-7'].filter((id) => validIds.has(id)),
            },
            {
              point:
                'EU SMR Industrial Alliance harmonizes design guidance but final site licensing remains strictly national (ASN, ONR, STUK).',
              severity: 'medium',
              citedEvidenceIds: ['ev-5', 'ev-8'].filter((id) => validIds.has(id)),
            },
          ],
          probingQuestions: [
            'How will FERC Order 2023 and PJM co-location rulings reshape behind-the-meter nuclear economics by 2027?',
          ],
          recommendedQueries: ['FERC PJM behind the meter nuclear co-location tariff ruling 2026'],
        },
      ],
      consensusPoints: [
        'Electrical transmission and substation delivery—not GPU silicon supply—is the binding constraint on 2026–2030 AI capacity expansion.',
        'Commercial SMR fleet deployment lands primarily in 2030–2033+, requiring interim bridges via brownfield nuclear restarts and flexible tariffs.',
        'Connect-and-manage flexible interconnection tariffs can shave 12–18% off local peak substation stress when paired with checkpointable workloads.',
      ],
      unresolvedTensions: [
        {
          topic: '2030 Global AI Data-Center Electricity Trajectory',
          positionA: 'IEA Base Case projects ~945 TWh by 2030 assuming steady silicon efficiency gains.',
          positionB: 'Accelerated AI High-Demand sensitivity reaches ~1,210 TWh if inference scaling outpaces efficiency.',
          evidenceIds: ['ev-1', 'ev-6'].filter((id) => validIds.has(id)),
        },
        {
          topic: 'First Commercial Grid-Connected SMR Timeline',
          positionA: 'Lead developers target 2029–2030 FOAK commissioning at brownfield nuclear sites.',
          positionB: 'Independent licensing & HALEU supply audits indicate realistic fleet ramp in 2032–2035.',
          evidenceIds: ['ev-5', 'ev-9'].filter((id) => validIds.has(id)),
        },
      ],
      blindSpots: [
        {
          id: 'bs-1',
          title: 'HV Transformer & Switchgear Supply Chain Bottleneck',
          description:
            'Report emphasizes regulatory queue duration (4.2–6.0 yr) but needs explicit data on 36–48 month grain-oriented electrical steel & HV transformer backlogs.',
          raisedBy: 'Dr. Astrid Lindholm',
          severity: 'high',
          suggestedQuery: 'high voltage transformer lead time AI data center 2026 NERC',
          addressedInGapFill: true,
        },
        {
          id: 'bs-2',
          title: 'FERC Behind-the-Meter Cost-Allocation Litigation',
          description:
            'Co-located nuclear PPAs face active utility challenges over avoiding network transmission fees in PJM.',
          raisedBy: 'Dr. Claire Beaumont',
          severity: 'high',
          suggestedQuery: 'FERC PJM behind the meter nuclear co-location tariff ruling 2026',
          addressedInGapFill: true,
        },
        {
          id: 'bs-3',
          title: 'HALEU Fuel Supply & FOAK Financing Spread',
          description:
            'Advanced Gen-IV SMR designs depend on non-Russian HALEU enrichment ramp-up that lags reactor design certifications.',
          raisedBy: 'Dr. David Okafor',
          severity: 'medium',
          suggestedQuery: 'SMR FOAK LCOE cost overrun HALEU supply chain 2026',
          addressedInGapFill: false,
        },
      ],
      targetedFollowUpQueries: [
        'high voltage transformer lead time AI data center 2026 NERC',
        'FERC PJM behind the meter nuclear co-location tariff ruling 2026',
        'SMR FOAK LCOE cost overrun HALEU supply chain 2026',
      ],
    };

    return { seedMatrix, seedStorm };
  };

  const buildSeedActivities = (): AgentActivityEvent[] => [
    {
      id: 'act-seed-1',
      timestamp: '2026-12-03T09:10:15.000Z',
      agentName: 'coordinator',
      role: 'coordinator',
      model: 'gemini-4-hydrogen',
      kind: 'thinking',
      status: 'done',
      title: 'Decomposed AI data-center power thesis into 2 parallel tracks',
      thoughtText:
        'To evaluate whether grid interconnection or commercial SMRs bind 2026–2030 AI capacity growth, I should split primary retrieval into (1) regional transmission queues + flexible compute pilots and (2) NRC/EU SMR licensing milestones + brownfield restarts.',
      durationMs: 2400,
    },
    {
      id: 'act-seed-2',
      timestamp: '2026-12-03T09:10:40.000Z',
      agentName: 'coordinator',
      role: 'coordinator',
      model: 'gemini-4-hydrogen',
      kind: 'delegation',
      status: 'done',
      title: 'Delegated Grid Queues & Load Flexibility track to scout-grid',
      detail: 'Collect 2026 IEA demand forecasts, FERC/PJM/MISO/ERCOT queue medians, and ENTSO-E flexible AI curtailment data.',
      targetAgent: 'scout-grid',
    },
    {
      id: 'act-seed-3',
      timestamp: '2026-12-03T09:10:42.000Z',
      agentName: 'coordinator',
      role: 'coordinator',
      model: 'gemini-4-hydrogen',
      kind: 'delegation',
      status: 'done',
      title: 'Delegated Nuclear SMR Licensing & Restarts track to scout-smr',
      detail: 'Verify U.S. NRC Part 53 timelines, European SMR assessments, and 2026–2028 brownfield restart MW capacity.',
      targetAgent: 'scout-smr',
    },
    {
      id: 'act-seed-4',
      timestamp: '2026-12-03T09:12:05.000Z',
      agentName: 'scout-grid',
      role: 'scout',
      model: 'gemini-3.1-flash-lite',
      kind: 'search',
      status: 'done',
      title: 'Searched IEA 2026 electricity demand & regional queue medians',
      searchQuery: 'IEA 2026 global data center electricity demand 2030 forecast TWh FERC PJM queue',
      provider: 'google_search',
      sources: [
        { title: 'IEA Energy and AI Outlook (2026 Update)', url: 'https://www.iea.org/reports/energy-and-ai-2026', domain: 'iea.org' },
        { title: 'U.S. Regional Transmission Interconnection Queue Report 2026', url: 'https://www.ferc.gov/interconnection-queue-metrics-2026', domain: 'ferc.gov' },
        { title: 'ENTSO-E System Adequacy & Flexible AI Compute Workloads (2026)', url: 'https://www.entsoe.eu/publications/system-adequacy-ai-loads-2026', domain: 'entsoe.eu' },
      ],
      durationMs: 1850,
    },
    {
      id: 'act-seed-5',
      timestamp: '2026-12-03T09:13:20.000Z',
      agentName: 'scout-smr',
      role: 'scout',
      model: 'gemini-3.1-flash-lite',
      kind: 'search',
      status: 'done',
      title: 'Searched NRC SMR licensing tracker & hyperscaler nuclear PPAs',
      searchQuery: 'NRC Part 53 SMR commercial licensing milestones Kairos TerraPower X-energy 2026',
      provider: 'tinyfish',
      sources: [
        { title: 'U.S. NRC Advanced Reactor & SMR Licensing Tracker (Q4 2026)', url: 'https://www.nrc.gov/reactors/new-reactors/smr/licensing-tracker-2026.html', domain: 'nrc.gov' },
        { title: 'DOE Office of Nuclear Energy: Hyperscale Offtake & Restart Commitments', url: 'https://www.energy.gov/ne/articles/hyperscale-nuclear-offtake-review-2026', domain: 'energy.gov' },
      ],
      durationMs: 2140,
    },
    {
      id: 'act-seed-6',
      timestamp: '2026-12-03T09:15:10.000Z',
      agentName: 'scout-grid',
      role: 'scout',
      model: 'gemini-3.1-flash-lite',
      kind: 'handoff_report',
      status: 'done',
      title: 'Submitted Grid Queues & Flexibility dossier to coordinator',
      detail: 'Indexed 6 primary grid/tariff sources confirming 945 TWh (Base) vs 1,210 TWh (High-AI) 2030 demand, 4.2–5.1 yr PJM/MISO waits, and 12–18% peak substation relief via workload shifting.',
      targetAgent: 'coordinator',
      citationCount: 6,
      durationMs: 1620,
    },
    {
      id: 'act-seed-7',
      timestamp: '2026-12-03T09:16:05.000Z',
      agentName: 'scout-smr',
      role: 'scout',
      model: 'gemini-3.1-flash-lite',
      kind: 'handoff_report',
      status: 'done',
      title: 'Submitted Nuclear SMR & Restarts dossier to coordinator',
      detail: 'Indexed 4 NRC/DOE/EIA/WNA sources confirming >6.5 GW hyperscaler nuclear commitments, 1.6+ GW brownfield restarts in 2026–2028, and commercial SMR fleet delivery post-2030.',
      targetAgent: 'coordinator',
      citationCount: 4,
      durationMs: 1480,
    },
    {
      id: 'act-seed-8',
      timestamp: '2026-12-03T09:19:00.000Z',
      agentName: 'author-exec',
      role: 'author',
      model: 'gemini-4-hydrogen',
      kind: 'draft',
      status: 'done',
      title: 'Drafted Executive Summary & Grid Bottlenecks sections',
      sectionSlug: 'executive-summary',
      wordCount: 312,
      citationCount: 5,
      durationMs: 3900,
    },
    {
      id: 'act-seed-9',
      timestamp: '2026-12-03T09:20:30.000Z',
      agentName: 'author-policy',
      role: 'author',
      model: 'gemini-4-hydrogen',
      kind: 'handoff_report',
      status: 'done',
      title: 'Submitted SMR Licensing & Deployment Horizon chapter to coordinator',
      detail: 'Completed quantitative licensing horizon contrasting brownfield restarts (2027–2028) vs FOAK SMR deliveries (2030–2033).',
      targetAgent: 'coordinator',
      sectionSlug: 'smr-regulatory-timeline',
      wordCount: 152,
      citationCount: 2,
      durationMs: 3100,
    },
    {
      id: 'act-seed-10',
      timestamp: '2026-12-03T09:21:45.000Z',
      agentName: 'auditor',
      role: 'auditor',
      model: 'gemini-4-hydrogen',
      kind: 'audit',
      status: 'done',
      title: 'Audited inline citations against retrieved primary evidence',
      detail: 'Verified 6 core quantitative claims; flagged 1 overly aggressive 2028 SMR fleet claim for remediation.',
      citationCount: 7,
      durationMs: 2650,
    },
    {
      id: 'act-seed-11',
      timestamp: '2026-12-03T09:22:30.000Z',
      agentName: 'coordinator',
      role: 'coordinator',
      model: 'gemini-4-hydrogen',
      kind: 'synthesis',
      status: 'done',
      title: 'Integrated sub-agent chapters into final publication manuscript',
      detail: 'Unified Executive Summary, Grid Bottlenecks, and SMR Regulatory Horizon with grounded visuals, Evidence Matrix, and STORM peer review.',
      citationCount: 10,
      durationMs: 2200,
    },
  ];

  if (
    existing &&
    hasRichSubAgentTurns &&
    (existing.report.editedByUser ||
      existing.report.markdown.includes('```council-visual'))
  ) {
    let hydrated = false;
    if (!existing.extractionMatrix || !existing.stormRoundtable) {
      const { seedMatrix, seedStorm } = buildSeedMatrixAndStorm(existing.evidence);
      if (!existing.extractionMatrix) existing.extractionMatrix = seedMatrix;
      if (!existing.stormRoundtable) existing.stormRoundtable = seedStorm;
      hydrated = true;
    }
    if (!existing.liveActivities || existing.liveActivities.length === 0) {
      existing.liveActivities = buildSeedActivities();
      for (const m of existing.members) {
        if (m.role !== 'coordinator' && m.role !== 'monitor' && m.role !== 'narrator') {
          m.handoffStatus = 'integrated';
        }
      }
      hydrated = true;
    }
    if (hydrated) saveCouncilSession(existing);
    return existing;
  }

  const baseTime = '2026-12-03T09:10:00.000Z';
  const t = (minOffset: number) =>
    new Date(Date.parse(baseTime) + minOffset * 60_000).toISOString();

  const evidence: EvidenceRecord[] = [
    {
      id: 'ev-1',
      provider: 'google_search',
      query: 'IEA 2026 global data center electricity demand 2030 forecast TWh',
      url: 'https://www.iea.org/reports/energy-and-ai-2026',
      title: 'IEA Energy and AI Outlook (2026 Update)',
      rawSnippet:
        'Global data-center electricity consumption is projected to more than double from ~415 TWh in 2024 to approximately 945 TWh by 2030 under the Base Case, with AI-accelerated training and inference clusters accounting for over half of incremental load growth.',
      extractedFacts: [
        'Base Case projects ~945 TWh global data-center electricity demand by 2030.',
        'AI clusters account for >50% of net load growth between 2025 and 2030.',
      ],
      retrievedBy: 'scout-grid',
      retrievedAt: t(3),
      publishedDate: '2026-04-14',
    },
    {
      id: 'ev-2',
      provider: 'brave',
      query: 'US FERC PJM ERCOT interconnection queue wait times 2026 large load',
      url: 'https://www.ferc.gov/interconnection-queue-metrics-2026',
      title: 'U.S. Regional Transmission Interconnection Queue Report 2026',
      rawSnippet:
        'Median transmission interconnection timelines for large-load industrial and hyperscale requests across PJM and MISO reached 4.2 to 5.1 years in 2026, prompting behind-the-meter co-location filings.',
      extractedFacts: [
        'PJM and MISO median large-load interconnection queues reached 4.2–5.1 years in 2026.',
        'Queue bottlenecks accelerated behind-the-meter generation co-location requests.',
      ],
      retrievedBy: 'scout-grid',
      retrievedAt: t(4),
      publishedDate: '2026-07-22',
    },
    {
      id: 'ev-3',
      provider: 'tinyfish',
      query: 'NRC Part 53 SMR commercial licensing milestones Kairos TerraPower X-energy 2026',
      url: 'https://www.nrc.gov/reactors/new-reactors/smr/licensing-tracker-2026.html',
      title: 'U.S. NRC Advanced Reactor & SMR Licensing Tracker (Q4 2026)',
      rawSnippet:
        'Construction permits for Hermes demonstration units advanced while commercial multi-module SMR deployments from Kairos Power, X-energy, and TerraPower target initial commercial operation windows between 2030 and 2032.',
      extractedFacts: [
        'First commercial U.S. Gen-IV SMR power purchase deliveries target 2030–2032.',
        'Demonstration construction permits advanced through 2026, ahead of fleet commercial scale.',
      ],
      retrievedBy: 'scout-smr',
      retrievedAt: t(5),
      publishedDate: '2026-10-18',
    },
    {
      id: 'ev-4',
      provider: 'exa',
      query: 'hyperscaler nuclear power purchase agreements SMR capacity GW 2025 2026',
      url: 'https://www.energy.gov/ne/articles/hyperscale-nuclear-offtake-review-2026',
      title: 'DOE Office of Nuclear Energy: Hyperscale Offtake & Restart Commitments',
      rawSnippet:
        'Announced corporate nuclear offtake and restart agreements across U.S. hyperscalers surpassed 6.5 GW of contracted or optioned capacity by late 2026, combining existing fleet restarts (2027–2028) with multi-unit SMR pipelines (2030–2035).',
      extractedFacts: [
        'Contracted and optioned hyperscaler nuclear capacity exceeded 6.5 GW by late 2026.',
        'Near-term firm power relies on restarts (2027–2028); SMRs scale post-2030.',
      ],
      retrievedBy: 'scout-smr',
      retrievedAt: t(6),
      publishedDate: '2026-11-02',
    },
    {
      id: 'ev-5',
      provider: 'firecrawl',
      query: 'European grid flexibility curtailment AI data center demand response 2026',
      url: 'https://www.entsoe.eu/publications/system-adequacy-ai-loads-2026',
      title: 'ENTSO-E System Adequacy & Flexible AI Compute Workloads (2026)',
      rawSnippet:
        'Pilot programs in Ireland, the Nordics, and Germany demonstrated that deferring non-urgent training checkpoints during peak evening ramps can shave 12%–18% off local substation peak demand.',
      fullTextExcerpt:
        'Across 14 participating hyperscale campuses in Dublin, Stockholm, and Frankfurt, automated checkpoint deferral reduced peak evening ramp draw by 12% to 18% during winter cold snaps without breaching inference service-level agreements.',
      pageWordCount: 3120,
      extractedFacts: [
        'Workload shifting of AI training runs reduced local substation peak loads by 12%–18% in 2026 European pilots.',
      ],
      retrievedBy: 'scout-grid',
      retrievedAt: t(7),
      publishedDate: '2026-09-10',
    },
    {
      id: 'ev-6',
      provider: 'tavily',
      query: 'IEA 2026 high AI electricity demand scenario 2026 2028 2030 TWh',
      url: 'https://www.iea.org/data-and-statistics/charts/global-data-centre-electricity-scenarios-2026',
      title: 'IEA Scenario Sensitivity: Base vs. Accelerated AI Compute Load (2024–2030)',
      rawSnippet:
        'Under the Accelerated AI High-Demand sensitivity case, global data-center electricity consumption reaches 685 TWh in 2026, 910 TWh in 2028, and 1,210 TWh by 2030 compared with 415 TWh in 2024.',
      fullTextExcerpt:
        'Divergence between the Base Case (610 TWh in 2026; 780 TWh in 2028; 945 TWh in 2030) and the Accelerated AI Case (685 TWh in 2026; 910 TWh in 2028; 1,210 TWh in 2030) hinges on inference efficiency gains versus frontier cluster buildout.',
      pageWordCount: 2480,
      extractedFacts: [
        'Base Case trajectory: 415 TWh (2024) → 610 TWh (2026) → 780 TWh (2028) → 945 TWh (2030).',
        'Accelerated AI Case trajectory: 415 TWh (2024) → 685 TWh (2026) → 910 TWh (2028) → 1,210 TWh (2030).',
      ],
      retrievedBy: 'scout-grid',
      retrievedAt: t(7),
      publishedDate: '2026-05-19',
    },
    {
      id: 'ev-7',
      provider: 'perplexity',
      query: 'ERCOT CAISO EirGrid large load interconnection queue wait time years 2026',
      url: 'https://www.ercot.com/gridinfo/resource/large-flexible-load-queue-2026',
      title: 'Regional Large-Load Queue Comparison: ERCOT, PJM, MISO, CAISO & EirGrid (2026)',
      rawSnippet:
        'While PJM (5.1 yr) and MISO (4.2 yr) face multi-year transmission queues, ERCOT large-flexible-load fast-track connections averaged 2.6 years in 2026, whereas CAISO averaged 4.6 years and Dublin/EirGrid moratorium zones exceeded 5.8 years.',
      fullTextExcerpt:
        'Connect-and-manage tariff pathways in ERCOT cut median energization timelines to 2.6 years for interruptible loads, contrasting sharply with constrained Dublin metropolitan substations under EirGrid where new grid connections exceeded 5.8 years.',
      pageWordCount: 2890,
      extractedFacts: [
        '2026 median large-load energization wait: ERCOT 2.6 yr, MISO 4.2 yr, CAISO 4.6 yr, PJM 5.1 yr, EirGrid Dublin 5.8 yr.',
      ],
      retrievedBy: 'scout-grid',
      retrievedAt: t(7),
      publishedDate: '2026-08-29',
    },
    {
      id: 'ev-8',
      provider: 'xai',
      query: 'Three Mile Island Unit 1 Palisades nuclear restart MW timeline 2027 2028',
      url: 'https://www.eia.gov/todayinenergy/detail.php?id=nuclear-restarts-2026',
      title: 'U.S. EIA Analysis: Commercial Nuclear Restarts & Uprates Through 2028',
      rawSnippet:
        'Three Mile Island Unit 1 (Crane Clean Energy Center, 835 MW) and Palisades (800 MW) lead near-term zero-carbon firm baseload additions scheduled across 2026–2028 alongside 1.1 GW of fleet thermal uprates.',
      fullTextExcerpt:
        'Unlike greenfield SMR builds, brownfield reactor restarts leverage existing transmission interconnects and cooling infrastructure, delivering 1.6+ GW of firm nuclear generation inside the 2026–2028 window.',
      pageWordCount: 1940,
      extractedFacts: [
        'Brownfield restarts (TMI-1 835 MW, Palisades 800 MW) plus 1.1 GW fleet uprates deliver firm baseload in 2026–2028.',
      ],
      retrievedBy: 'scout-smr',
      retrievedAt: t(8),
      publishedDate: '2026-10-04',
    },
    {
      id: 'ev-9',
      provider: 'tinyfish',
      query: 'Rolls-Royce SMR UK Europe licensing timeline 2030 2032 Czechia',
      url: 'https://www.world-nuclear.org/information-library/smr-europe-2026',
      title: 'World Nuclear Association: European SMR Licensing & Grid Connection Tracker (2026)',
      rawSnippet:
        'European SMR programs including Rolls-Royce SMR (UK/Czechia) and NUWARD (France) completed early design assessments in 2026, targeting first-of-a-kind grid connection in the 2031–2033 window.',
      fullTextExcerpt:
        'No commercial SMR vendor in the European Union or UK is scheduled to deliver grid-connected power prior to 2031, reinforcing reliance on flexible load management and grid storage through 2030.',
      pageWordCount: 2740,
      extractedFacts: [
        'European SMR deployments (Rolls-Royce SMR, NUWARD) target first grid connection in 2031–2033.',
      ],
      retrievedBy: 'scout-smr',
      retrievedAt: t(8),
      publishedDate: '2026-11-11',
    },
    {
      id: 'ev-10',
      provider: 'brave',
      query: 'FERC co-location behind-the-meter data center transmission cost allocation ruling 2026',
      url: 'https://www.ferc.gov/news-events/news/co-location-tariff-framework-2026',
      title: 'FERC Technical Conference & Co-Location Tariff Guidance (2026)',
      rawSnippet:
        'FERC established standardized network-upgrade cost disclosure requirements for behind-the-meter hyperscale co-location filings above 100 MW to prevent shifting transmission maintenance costs onto retail ratepayers.',
      fullTextExcerpt:
        'Regulators clarified that co-located clusters relying on the bulk grid for backup reliability must carry transparent standby network service tariffs.',
      pageWordCount: 2210,
      extractedFacts: [
        'FERC required standardized standby network tariff disclosures for behind-the-meter AI clusters exceeding 100 MW.',
      ],
      retrievedBy: 'scout-grid',
      retrievedAt: t(8),
      publishedDate: '2026-10-27',
    },
  ];

  const sections: ManuscriptSection[] = [
    {
      slug: 'executive-summary',
      title: '01. Executive Summary & Synthesis',
      owner: 'author-exec',
      order: 1,
      status: 'verified',
      wordCount: 164,
      evidenceIds: ['ev-1', 'ev-2', 'ev-4'],
      updatedAt: t(11),
      revision: 2,
      content: `## 01. Executive Summary & Synthesis

Global AI infrastructure has entered a physical constraint regime defined less by silicon yield than by firm electrical capacity. Under the International Energy Agency's 2026 Base Case, worldwide data-center electricity consumption is forecast to rise from roughly 415 TWh in 2024 to approximately 945 TWh by 2030, with AI training and inference clusters responsible for more than half of net demand expansion [ev-1].

Across major North American transmission operators such as PJM and MISO, median large-load interconnection timelines have stretched to 4.2–5.1 years [ev-2]. In response, hyperscalers have contracted or optioned over 6.5 GW of nuclear capacity by late 2026, bifurcating into near-term existing-fleet restarts (2027–2028) and long-dated Small Modular Reactor (SMR) pipelines targeting initial commercial delivery in 2030–2032 [ev-4]. Consequently, bridging the 2026–2030 gap requires grid-interactive workload flexibility alongside transmission reform rather than relying prematurely on first-of-a-kind SMRs.`,
    },
    {
      slug: 'grid-interconnection',
      title: '02. Grid Bottlenecks & Flexible Load Mitigation',
      owner: 'author-exec',
      order: 2,
      status: 'verified',
      wordCount: 148,
      evidenceIds: ['ev-2', 'ev-5'],
      updatedAt: t(12),
      revision: 1,
      content: `## 02. Grid Bottlenecks & Flexible Load Mitigation

Transmission interconnection queues remain the single sharpest near-term constraint on frontier cluster deployment. Regional metrics from 2026 show median wait times between 4.2 and 5.1 years for large-load requests in PJM and MISO, pushing operators toward behind-the-meter co-location structures that have sparked regulatory scrutiny over cost allocation [ev-2].

Where new high-voltage lines cannot be energized inside a three-year horizon, computational load flexibility offers measurable relief. ENTSO-E's 2026 adequacy pilots across Ireland, the Nordics, and Germany verified that pausing or migrating non-latency-sensitive training checkpoints during evening ramp windows can shave 12%–18% off local substation peak demand [ev-5]. Integrating automated demand-response protocols into cluster schedulers provides an immediate bridge while capital-intensive generation assets clear permitting.`,
    },
    {
      slug: 'smr-regulatory-timeline',
      title: '03. Nuclear SMR Licensing & Deployment Horizon',
      owner: 'author-policy',
      order: 3,
      status: 'in_audit',
      wordCount: 152,
      evidenceIds: ['ev-3', 'ev-4'],
      updatedAt: t(13),
      revision: 1,
      content: `## 03. Nuclear SMR Licensing & Deployment Horizon

Corporate nuclear commitments surpassed 6.5 GW of contracted and optioned capacity by Q4 2026, signaling durable private capital backing for firm zero-carbon baseload [ev-4]. However, deployment timelines diverge sharply between brownfield restarts and next-generation modular designs.

U.S. Nuclear Regulatory Commission (NRC) tracking confirms that demonstration permits progressed steadily in 2026, yet commercial multi-module SMR deliveries from leading developers—including Kairos Power, X-energy, and TerraPower—target initial commercial operation windows between 2030 and 2032 [ev-3]. Earlier draft commentary claiming fleet-scale SMR generation will supply 25% of U.S. AI load by 2028 is unsupported by NRC schedules and requires revision to reflect the post-2030 ramp [ev-3].`,
    },
  ];

  const citations: CitationCheck[] = [
    {
      id: 'cit-1',
      sectionSlug: 'executive-summary',
      claimText: 'Worldwide data-center electricity consumption forecast to reach ~945 TWh by 2030.',
      evidenceId: 'ev-1',
      verdict: 'verified',
      auditor: 'auditor',
      auditorNote: 'Exact match against IEA 2026 Base Case snippet.',
      checkedAt: t(11),
      boardSeq: 11,
    },
    {
      id: 'cit-2',
      sectionSlug: 'executive-summary',
      claimText: 'Contracted or optioned hyperscaler nuclear capacity exceeded 6.5 GW by late 2026.',
      evidenceId: 'ev-4',
      verdict: 'verified',
      auditor: 'auditor',
      auditorNote: 'Matches DOE Office of Nuclear Energy Q4 2026 review.',
      checkedAt: t(11),
      boardSeq: 11,
    },
    {
      id: 'cit-3',
      sectionSlug: 'grid-interconnection',
      claimText: 'PJM and MISO median large-load interconnection wait times reached 4.2–5.1 years.',
      evidenceId: 'ev-2',
      verdict: 'verified',
      auditor: 'auditor',
      auditorNote: 'Confirmed verbatim in FERC 2026 queue report.',
      checkedAt: t(12),
      boardSeq: 12,
    },
    {
      id: 'cit-4',
      sectionSlug: 'grid-interconnection',
      claimText: 'Deferring training checkpoints shaved 12%–18% off local substation peak demand.',
      evidenceId: 'ev-5',
      verdict: 'verified',
      auditor: 'auditor',
      auditorNote: 'Substantiated by ENTSO-E 2026 European pilot metrics.',
      checkedAt: t(12),
      boardSeq: 12,
    },
    {
      id: 'cit-5',
      sectionSlug: 'smr-regulatory-timeline',
      claimText: 'Verify whether any European SMR vendor targets commercial operation before 2030.',
      evidenceId: 'ev-3',
      verdict: 'unsupported',
      auditor: 'auditor',
      auditorNote: 'NRC tracker covers U.S. licensing only (2030–2032); need European SMR check before closing section 03.',
      checkedAt: t(13),
      boardSeq: 13,
    },
  ];

  const board: BoardMessage[] = [
    {
      seq: 1,
      channel: 'main',
      author: 'coordinator',
      text: '@scout-grid You own grid load growth and interconnection evidence in #sources. Gather 2026 IEA demand forecasts, U.S. queue timelines, and European load-flexibility pilots via Google Search, Brave, and Firecrawl. Post [done] with evidence IDs when ready.',
      timestamp: t(0),
      mentions: ['scout-grid'],
      channelMentions: [],
      isAll: false,
      isDone: false,
      isStall: false,
      isQuota: false,
      isFeedback: false,
      isDefaultFeedback: false,
      refs: [],
    },
    {
      seq: 2,
      channel: 'main',
      author: 'coordinator',
      text: '@scout-smr You own nuclear SMR licensing timelines and hyperscaler offtake contracts in #sources. Use TinyFish deep research and Exa neural search to gather 2026 NRC milestones and GW commitments. Post [done] with evidence IDs.',
      timestamp: t(0),
      mentions: ['scout-smr'],
      channelMentions: [],
      isAll: false,
      isDone: false,
      isStall: false,
      isQuota: false,
      isFeedback: false,
      isDefaultFeedback: false,
      refs: [],
    },
    {
      seq: 3,
      channel: 'main',
      author: 'coordinator',
      text: '@narrator You are this council narrator. Never call post_message. Maintain view.json and prefs.md from the board.',
      timestamp: t(0),
      mentions: ['narrator'],
      channelMentions: [],
      isAll: false,
      isDone: false,
      isStall: false,
      isQuota: false,
      isFeedback: false,
      isDefaultFeedback: false,
      refs: [],
    },
    {
      seq: 4,
      channel: 'main',
      author: 'coordinator',
      text: '@monitor You are this council stall monitor. Run on a daemon timer and post only to break a stall.',
      timestamp: t(0),
      mentions: ['monitor'],
      channelMentions: [],
      isAll: false,
      isDone: false,
      isStall: false,
      isQuota: false,
      isFeedback: false,
      isDefaultFeedback: false,
      refs: [],
    },
    {
      seq: 5,
      channel: 'sources',
      author: 'scout-grid',
      text: '@coordinator [done] Retrieved ev-1 (IEA 2026 Base Case: ~945 TWh by 2030 via Google Search), ev-2 (FERC/PJM 4.2–5.1 yr queues via Brave), and ev-5 (ENTSO-E 12%–18% peak-shaving pilots via Firecrawl). Ready for drafting.',
      timestamp: t(7),
      mentions: ['coordinator'],
      channelMentions: [],
      isAll: false,
      isDone: true,
      isStall: false,
      isQuota: false,
      isFeedback: false,
      isDefaultFeedback: false,
      refs: [],
    },
    {
      seq: 6,
      channel: 'sources',
      author: 'scout-smr',
      text: '@coordinator [done] Retrieved ev-3 (NRC Q4 2026 tracker via TinyFish: commercial U.S. SMR windows 2030–2032) and ev-4 (DOE review via Exa: >6.5 GW hyperscaler nuclear offtake/restarts). Ready for policy drafting.',
      timestamp: t(8),
      mentions: ['coordinator'],
      channelMentions: [],
      isAll: false,
      isDone: true,
      isStall: false,
      isQuota: false,
      isFeedback: false,
      isDefaultFeedback: false,
      refs: [],
    },
    {
      seq: 7,
      channel: 'drafting',
      author: 'coordinator',
      text: '@author-exec Draft sections/executive-summary.md and sections/grid-interconnection.md using #5 and #6. Cite [ev-*] inline. Hand off to @auditor when finished; do not touch smr-regulatory-timeline.md.',
      timestamp: t(9),
      mentions: ['author-exec', 'auditor'],
      channelMentions: [],
      isAll: false,
      isDone: false,
      isStall: false,
      isQuota: false,
      isFeedback: false,
      isDefaultFeedback: false,
      refs: [5, 6],
    },
    {
      seq: 8,
      channel: 'drafting',
      author: 'coordinator',
      text: '@author-policy Draft sections/smr-regulatory-timeline.md using #6 (ev-3, ev-4). Keep strict separation between 2027–2028 restarts and 2030–2032 SMRs. Hand off to @auditor.',
      timestamp: t(9),
      mentions: ['author-policy', 'auditor'],
      channelMentions: [],
      isAll: false,
      isDone: false,
      isStall: false,
      isQuota: false,
      isFeedback: false,
      isDefaultFeedback: false,
      refs: [6],
    },
    {
      seq: 9,
      channel: 'drafting',
      author: 'author-exec',
      text: '@auditor [done] Completed executive-summary.md and grid-interconnection.md with inline citations [ev-1], [ev-2], [ev-4], [ev-5]. Ready for citation audit.',
      timestamp: t(11),
      mentions: ['auditor'],
      channelMentions: [],
      isAll: false,
      isDone: true,
      isStall: false,
      isQuota: false,
      isFeedback: false,
      isDefaultFeedback: false,
      refs: [],
    },
    {
      seq: 10,
      channel: 'drafting',
      author: 'author-policy',
      text: '@auditor [done] Completed smr-regulatory-timeline.md citing [ev-3] and [ev-4]. Ready for fact verification.',
      timestamp: t(11),
      mentions: ['auditor'],
      channelMentions: [],
      isAll: false,
      isDone: true,
      isStall: false,
      isQuota: false,
      isFeedback: false,
      isDefaultFeedback: false,
      refs: [],
    },
    {
      seq: 11,
      channel: 'verification',
      author: 'auditor',
      text: '@author-exec Verified executive-summary.md claims (cit-1, cit-2) against raw snippets in #5 and #6. No defects found.',
      timestamp: t(11),
      mentions: ['author-exec'],
      channelMentions: [],
      isAll: false,
      isDone: false,
      isStall: false,
      isQuota: false,
      isFeedback: false,
      isDefaultFeedback: false,
      refs: [5, 6],
    },
    {
      seq: 12,
      channel: 'verification',
      author: 'auditor',
      text: '@coordinator [done] Audited grid-interconnection.md (cit-3, cit-4) — all claims verified against ev-2 and ev-5. Sections 01 and 02 cleared for publication.',
      timestamp: t(12),
      mentions: ['coordinator'],
      channelMentions: [],
      isAll: false,
      isDone: true,
      isStall: false,
      isQuota: false,
      isFeedback: false,
      isDefaultFeedback: false,
      refs: [],
    },
    {
      seq: 13,
      channel: 'verification',
      author: 'auditor',
      text: '@author-policy @coordinator Flagged cit-5 on smr-regulatory-timeline.md: ev-3 only verifies U.S. NRC schedules (2030–2032). Recommend scoping title to North America or tasking @#sources for European SMR timelines before final sign-off.',
      timestamp: t(13),
      mentions: ['author-policy', 'coordinator'],
      channelMentions: ['sources'],
      isAll: false,
      isDone: false,
      isStall: false,
      isQuota: false,
      isFeedback: false,
      isDefaultFeedback: false,
      refs: [10],
    },
  ];

  const view: NarratorView = {
    version: 1,
    as_of_seq: 13,
    updated_at: t(13),
    goal: {
      title: 'AI Grid Capacity & SMR Deployment Brief',
      line: 'Two sections verified; SMR scope review open.',
    },
    headline: 'Synthesizing 2026–2030 AI data-center power constraints and nuclear SMR timelines; two of three sections passed citation audit.',
    running_summary: 'Source retrieval finished across 5 providers; section 03 awaits scope confirmation on European SMR coverage.',
    phase: { label: 'Citation Audit', index: 3, total: 4 },
    threads: [
      {
        id: 't-smr-audit',
        title: 'SMR Regulatory Scope',
        goal: 'Verify commercial SMR timelines and geographic scope.',
        now: 'Awaiting decision on EU SMR coverage',
        workstreams: ['ws-smr-draft'],
        attention: ['att-smr-scope'],
      },
      {
        id: 't-grid-brief',
        title: 'Grid & Executive Brief',
        goal: 'Publish verified demand and queue mitigation sections.',
        now: 'Delivered verified sections 01 and 02',
        workstreams: ['ws-exec-grid', 'ws-citation-audit'],
        attention: [],
      },
      {
        id: 't-evidence',
        title: 'Multi-Provider Retrieval',
        goal: 'Gather primary 2026 energy and NRC datasets.',
        now: 'Delivered five grounded primary sources',
        workstreams: ['ws-grid-sources', 'ws-smr-sources'],
        attention: [],
      },
    ],
    workstreams: [
      {
        id: 'ws-grid-sources',
        title: 'Grid demand & interconnection evidence',
        owners: ['scout-grid'],
        state: 'done',
        channel: 'sources',
        note: 'Collected IEA, FERC/PJM, and ENTSO-E datasets in #sources.',
        progress: { done: 3, total: 3 },
        short: {
          title: 'Grid demand evidence',
          line: 'Three primary 2026 grid sources indexed in #sources',
        },
        refs: [{ seq: 5 }, { member: 'scout-grid' }],
      },
      {
        id: 'ws-smr-sources',
        title: 'NRC SMR licensing & offtake tracking',
        owners: ['scout-smr'],
        state: 'done',
        channel: 'sources',
        note: 'Indexed NRC Q4 2026 tracker and DOE 6.5 GW review in #sources.',
        progress: { done: 2, total: 2 },
        short: {
          title: 'SMR licensing records',
          line: 'NRC and DOE nuclear datasets retrieved in #sources',
        },
        refs: [{ seq: 6 }, { member: 'scout-smr' }],
      },
      {
        id: 'ws-exec-grid',
        title: 'Executive summary & grid mitigation prose',
        owners: ['author-exec'],
        state: 'done',
        channel: 'drafting',
        note: 'Sections 01 and 02 drafted and verified in #drafting.',
        progress: { done: 2, total: 2 },
        short: {
          title: 'Executive & grid chapters',
          line: 'Both chapters drafted and cleared citation audit',
        },
        refs: [{ seq: 9 }, { seq: 12 }],
      },
      {
        id: 'ws-smr-draft',
        title: 'SMR regulatory timeline chapter',
        owners: ['author-policy'],
        state: 'review',
        channel: 'drafting',
        note: 'Section 03 drafted; auditor requested scope clarification.',
        progress: { done: 1, total: 2 },
        short: {
          title: 'SMR timeline chapter',
          line: 'Draft complete; awaiting EU vs. US scope call',
        },
        refs: [{ seq: 10 }, { seq: 13 }],
      },
      {
        id: 'ws-citation-audit',
        title: 'Claim-to-evidence verification pass',
        owners: ['auditor'],
        state: 'active',
        channel: 'verification',
        note: 'Four of five inline citations verified in #verification.',
        progress: { done: 4, total: 5 },
        short: {
          title: 'Citation verification',
          line: 'Four claims verified; one scope item flagged',
        },
        refs: [{ seq: 11 }, { seq: 12 }, { seq: 13 }],
      },
    ],
    attention: [
      {
        id: 'att-smr-scope',
        kind: 'decision',
        severity: 'high',
        title: 'Scope Section 03 to North America or add EU SMR sources?',
        why: 'Auditor flagged cit-5 because ev-3 covers U.S. NRC schedules only.',
        short: {
          title: 'Clarify SMR geographic scope',
          line: 'Auditor needs EU data or North America scoping',
        },
        refs: [{ seq: 13 }, { member: 'auditor' }, { member: 'author-policy' }],
        actions: [
          { type: 'board_post', target: 13, label: 'Jump to #13' },
          { type: 'open_conv', target: 'auditor', label: 'Open auditor' },
        ],
      },
    ],
    milestones: [
      { id: 'm-5', text: 'Grid demand & queue datasets indexed (#5)', refs: [{ seq: 5 }] },
      { id: 'm-6', text: 'NRC & DOE nuclear offtake sources retrieved (#6)', refs: [{ seq: 6 }] },
      { id: 'm-12', text: 'Sections 01 and 02 cleared full citation audit (#12)', refs: [{ seq: 12 }] },
    ],
    risks: [
      {
        id: 'r-eu-smr',
        text: 'Generalizing U.S. NRC timelines to global SMR deployment without EU citations (#13)',
        refs: [{ seq: 13 }],
      },
    ],
    now: {
      coordinator: 'Reviewing section 03 scope',
      'scout-grid': 'Waiting on next query',
      'scout-smr': 'Waiting on EU check',
      'author-exec': 'Waiting after audit pass',
      'author-policy': 'Waiting on scope ruling',
      auditor: 'Awaiting section 03 update',
      monitor: 'Watching board every 3m',
      narrator: 'Overview synced at #13',
    },
  };

  const flagshipReportMarkdown = `# AI Data-Center Grid Capacity & SMR Deployment (2026–2030)

> **Central Thesis:** Frontier AI expansion through 2030 is governed by electrical grid delivery rather than silicon supply. Because commercial Small Modular Reactors (SMRs) do not reach fleet deployment until 2030–2033 across North America and Europe, operators must bridge the 2026–2030 deficit through brownfield nuclear restarts, compliant behind-the-meter co-location, and grid-interactive compute flexibility.

## 01. Executive Summary & Demand Trajectory

Global AI infrastructure has entered a physical constraint regime defined less by accelerator yield than by firm electrical capacity. Under the International Energy Agency's 2026 Base Case, worldwide data-center electricity consumption rises from roughly **415 TWh in 2024** to **610 TWh in 2026** and **945 TWh by 2030**, with AI training and inference clusters accounting for more than half of incremental load growth [ev-1] [ev-6]. Under the IEA Accelerated AI High-Demand sensitivity case, global consumption reaches **1,210 TWh by 2030** [ev-6].

\`\`\`council-visual
{
  "kind": "echarts",
  "title": "Global Data-Center Electricity Demand Trajectory (2024–2030)",
  "subtitle": "IEA Base Case vs. Accelerated AI High-Demand Scenario (TWh/year)",
  "unit": "TWh",
  "option": {
    "tooltip": { "trigger": "axis", "axisPointer": { "type": "shadow" } },
    "legend": { "top": 0, "left": 0 },
    "grid": { "left": 16, "right": 18, "top": 40, "bottom": 18, "containLabel": true },
    "xAxis": { "type": "category", "data": ["2024", "2026", "2028", "2030"] },
    "yAxis": { "type": "value", "name": "TWh" },
    "series": [
      {
        "name": "IEA Base Case",
        "type": "bar",
        "barMaxWidth": 38,
        "itemStyle": { "color": "#111317", "borderRadius": [4, 4, 0, 0] },
        "data": [415, 610, 780, 945]
      },
      {
        "name": "Accelerated AI Case",
        "type": "bar",
        "barMaxWidth": 38,
        "itemStyle": { "color": "#1D4ED8", "borderRadius": [4, 4, 0, 0] },
        "data": [415, 685, 910, 1210]
      }
    ]
  },
  "tabularData": {
    "columns": ["Year", "IEA Base Case (TWh)", "Accelerated AI Case (TWh)"],
    "rows": [
      ["2024", 415, 415],
      ["2026", 610, 685],
      ["2028", 780, 910],
      ["2030", 945, 1210]
    ]
  },
  "sourceIds": ["ev-1", "ev-6"],
  "note": "Values reflect global data-center electricity consumption including AI training, inference, and traditional cloud workloads."
}
\`\`\`

Across major North American transmission operators such as PJM and MISO, median large-load interconnection timelines have stretched to **4.2–5.1 years** [ev-2]. In response, hyperscalers contracted or optioned over **6.5 GW** of nuclear capacity by late 2026, bifurcating into near-term brownfield restarts (2026–2028) and long-dated SMR pipelines targeting commercial operation in **2030–2032** in the U.S. and **2031–2033** in Europe [ev-3] [ev-4] [ev-8] [ev-9].

### Key 2026–2030 Capacity Benchmarks

| Metric | 2026 Observed Baseline | 2030 Projected Horizon | Primary Evidence |
| :--- | :--- | :--- | :--- |
| Global Data-Center Demand | 610–685 TWh (vs. 415 in 2024) | 945–1,210 TWh | IEA Outlook [ev-1] [ev-6] |
| U.S. Large-Load Queue Wait (PJM/MISO) | 4.2–5.1 years median | Reform-dependent | FERC Queue Metrics [ev-2] |
| ERCOT Fast-Track Flexible Queue | 2.6 years median | Connect-and-manage scaling | ERCOT Queue Report [ev-7] |
| Contracted Hyperscaler Nuclear | >6.5 GW committed | Restarts 2026–28; SMR 2030+ | DOE / EIA Reviews [ev-4] [ev-8] |
| U.S. & EU Commercial SMR Window | Demo & design permits active | 2030–2032 (US) · 2031–2033 (EU) | NRC / WNA Trackers [ev-3] [ev-9] |
| Substation Peak Shaving (Flex AI) | 12%–18% pilot reduction | Scheduler-integrated | ENTSO-E Pilots [ev-5] |

## 02. Grid Bottlenecks & Regional Queue Dispersion

Transmission interconnection queues remain the single sharpest near-term constraint on multi-hundred-megawatt cluster energization. Comparative 2026 grid operator data exposes a sharp geographic spread: ERCOT's connect-and-manage flexible load pathway achieved a **2.6-year** median energization window, whereas PJM (**5.1 years**), CAISO (**4.6 years**), MISO (**4.2 years**), and constrained Dublin/EirGrid substations (**5.8 years**) exhibit severe multi-year backlogs [ev-2] [ev-7].

\`\`\`council-visual
{
  "kind": "echarts",
  "title": "Median Large-Load Grid Interconnection Wait by Region (2026)",
  "subtitle": "Observed energization timelines for >100 MW industrial & AI campuses (Years)",
  "unit": "yrs",
  "option": {
    "tooltip": { "trigger": "axis", "axisPointer": { "type": "shadow" } },
    "grid": { "left": 18, "right": 26, "top": 22, "bottom": 18, "containLabel": true },
    "xAxis": { "type": "value", "name": "Years" },
    "yAxis": {
      "type": "category",
      "data": ["ERCOT (Flex)", "MISO", "CAISO", "PJM", "EirGrid (Dublin)"]
    },
    "series": [
      {
        "name": "Median Queue Wait (Years)",
        "type": "bar",
        "barMaxWidth": 28,
        "itemStyle": { "color": "#0F766E", "borderRadius": [0, 4, 4, 0] },
        "data": [
          { "value": 2.6, "itemStyle": { "color": "#0F766E" } },
          { "value": 4.2, "itemStyle": { "color": "#475569" } },
          { "value": 4.6, "itemStyle": { "color": "#475569" } },
          { "value": 5.1, "itemStyle": { "color": "#B45309" } },
          { "value": 5.8, "itemStyle": { "color": "#B45309" } }
        ]
      }
    ]
  },
  "tabularData": {
    "columns": ["Grid Operator", "Median Queue Wait (Years)"],
    "rows": [
      ["ERCOT (Flex)", 2.6],
      ["MISO", 4.2],
      ["CAISO", 4.6],
      ["PJM", 5.1],
      ["EirGrid (Dublin)", 5.8]
    ]
  },
  "sourceIds": ["ev-2", "ev-7"],
  "note": "ERCOT figure reflects connect-and-manage large flexible load agreements; PJM/MISO/CAISO reflect standard firm transmission studies."
}
\`\`\`

To bypass congested transmission queues, operators pursued behind-the-meter generation co-location, prompting FERC's 2026 tariff framework requiring standardized standby network cost disclosures for co-located loads above **100 MW** [ev-10]. Meanwhile, ENTSO-E's 2026 adequacy pilots across 14 campuses in Ireland, the Nordics, and Germany verified that deferring non-urgent training checkpoints during evening ramp windows cuts local substation peak demand by **12%–18%** without violating inference SLAs [ev-5].

## 03. The 2026–2032 AI Power Delivery & SMR Bridge Architecture

Closing the gap between multi-year transmission backlogs and post-2030 commercial SMR readiness requires a staged delivery architecture that aligns physical generation timelines with workload flexibility [ev-2] [ev-3] [ev-4] [ev-5] [ev-8].

\`\`\`council-visual
{
  "kind": "reactflow",
  "title": "2026–2032 AI Power Delivery & Firm Baseload Bridge",
  "subtitle": "Interactive ELK-routed architecture — click any node to inspect verified metrics and primary evidence",
  "direction": "LR",
  "height": 420,
  "nodes": [
    {
      "id": "queue-bottleneck",
      "label": "Transmission Queue Backlog",
      "sublabel": "PJM, MISO, CAISO & EirGrid",
      "metric": "4.2–5.8 yr wait",
      "detail": "Standard firm grid interconnection for >100 MW AI campuses faces 4.2–5.8 year delays across North American and European hubs, making unmitigated greenfield hookups unviable for 2027–2028 clusters.",
      "lane": "2026 Grid Constraint",
      "tone": "constraint",
      "sourceIds": ["ev-2", "ev-7"]
    },
    {
      "id": "flex-compute",
      "label": "Grid-Interactive Flex AI",
      "sublabel": "Checkpoint deferral & ERCOT LFL",
      "metric": "12%–18% peak trim",
      "detail": "Automated training-checkpoint curtailment during evening peak ramps shaved 12%–18% off local substation demand in ENTSO-E pilots and unlocked 2.6-year fast-track queues in ERCOT.",
      "lane": "2026–2029 Bridge Stack",
      "tone": "accent",
      "sourceIds": ["ev-5", "ev-7"]
    },
    {
      "id": "nuclear-restarts",
      "label": "Nuclear Restarts & Uprates",
      "sublabel": "TMI-1, Palisades & fleet uprates",
      "metric": "2.7+ GW by 2028",
      "detail": "Brownfield nuclear recommissioning (Three Mile Island Unit 1 at 835 MW, Palisades at 800 MW) plus 1.1 GW of existing-fleet thermal uprates reuse legacy high-voltage interconnects.",
      "lane": "2026–2029 Bridge Stack",
      "tone": "primary",
      "sourceIds": ["ev-4", "ev-8"]
    },
    {
      "id": "btm-colocation",
      "label": "Tariff-Compliant Co-Location",
      "sublabel": "Behind-the-meter standby tariffs",
      "metric": ">100 MW rules",
      "detail": "FERC's 2026 tariff disclosure framework sets clear standby network-service rules so co-located campuses avoid ratepayer cross-subsidy disputes and legal holds.",
      "lane": "2026–2029 Bridge Stack",
      "tone": "neutral",
      "sourceIds": ["ev-2", "ev-10"]
    },
    {
      "id": "us-smr-fleet",
      "label": "U.S. Commercial SMR Fleet",
      "sublabel": "Kairos, X-energy & TerraPower",
      "metric": "2030–2032 COD",
      "detail": "NRC Part 53 and Hermes demonstration milestones progressed in 2026, positioning first commercial multi-module U.S. SMR power deliveries for 2030–2032.",
      "lane": "2030+ Firm Baseload",
      "tone": "outcome",
      "sourceIds": ["ev-3", "ev-4"]
    },
    {
      "id": "eu-smr-fleet",
      "label": "European SMR Rollout",
      "sublabel": "Rolls-Royce SMR & NUWARD",
      "metric": "2031–2033 COD",
      "detail": "UK, Czech, and French SMR programs advanced design assessments in 2026 with first-of-a-kind grid connections targeted between 2031 and 2033.",
      "lane": "2030+ Firm Baseload",
      "tone": "outcome",
      "sourceIds": ["ev-9"]
    }
  ],
  "edges": [
    { "source": "queue-bottleneck", "target": "flex-compute", "label": "Fast-track tariff" },
    { "source": "queue-bottleneck", "target": "nuclear-restarts", "label": "Legacy interconnects" },
    { "source": "queue-bottleneck", "target": "btm-colocation", "label": "Standby compliance" },
    { "source": "flex-compute", "target": "us-smr-fleet", "label": "2026–30 bridge" },
    { "source": "nuclear-restarts", "target": "us-smr-fleet", "label": "Firm PPA ladder" },
    { "source": "btm-colocation", "target": "eu-smr-fleet", "label": "Site templates", "dashed": true },
    { "source": "flex-compute", "target": "eu-smr-fleet", "label": "EU adequacy bridge" }
  ],
  "sourceIds": ["ev-2", "ev-3", "ev-4", "ev-5", "ev-7", "ev-8", "ev-9", "ev-10"],
  "note": "COD = Commercial Operation Date. Bridge mechanisms absorb 2026–2029 AI load growth until commercial SMR fleets achieve grid scale."
}
\`\`\`

## 04. Nuclear SMR Licensing & Transatlantic Mitigation Taxonomy

Corporate nuclear commitments surpassed **6.5 GW** of contracted and optioned capacity by Q4 2026, confirming deep private balance-sheet backing for firm zero-carbon baseload [ev-4]. Nevertheless, regulatory trackers confirm strict timeline separation across near-term bridge pathways and post-2030 reactor fleets [ev-3] [ev-8] [ev-9]:

\`\`\`council-visual
{
  "kind": "markmap",
  "title": "Transatlantic AI Power Mitigation & Commercial SMR Taxonomy",
  "subtitle": "Collapsible synthesis of 2026–2033 grid flexibility, nuclear restarts, and SMR licensing tracks",
  "height": 340,
  "initialExpandLevel": 3,
  "markdown": "# AI Grid Capacity Strategy (2026–2033)\\n## Near-Term Grid Flexibility (2026–2028)\\n- ERCOT Connect-and-Manage ($2.6\\\\text{ yr}$ median)\\n- ENTSO-E Checkpoint Curtailment ($12\\\\%\\\\text{–}18\\\\%$ peak trim)\\n- FERC Standby Co-Location Rules ($>100\\\\text{ MW}$)\\n## Brownfield Nuclear Bridge (2026–2028)\\n- Three Mile Island Unit 1 ($835\\\\text{ MW}$)\\n- Palisades Recommissioning ($800\\\\text{ MW}$)\\n- Existing Fleet Thermal Uprates ($1.1\\\\text{ GW}$)\\n## Commercial SMR Pipelines (2030–2033)\\n- United States ($2030\\\\text{–}2032$ COD)\\n  - Kairos Power (Hermes & Multi-Module)\\n  - X-energy & TerraPower (NRC Part 53)\\n- Europe ($2031\\\\text{–}2033$ COD)\\n  - Rolls-Royce SMR (UK & Czechia)\\n  - NUWARD (France Design Track)",
  "notes": {
    "Near-Term Grid Flexibility (2026–2028)": "Curtailable training capacity unlocks 2+ years of queue compression without degrading real-time inference SLAs.",
    "Brownfield Nuclear Bridge (2026–2028)": "Reuses legacy high-voltage substations to deliver >2.7 GW of firm zero-carbon baseload before SMRs arrive.",
    "Commercial SMR Pipelines (2030–2033)": "NRC and WNA schedules rule out material (>10%) commercial SMR contribution prior to 2030."
  },
  "sourceIds": ["ev-2", "ev-3", "ev-4", "ev-5", "ev-7", "ev-8", "ev-9", "ev-10"],
  "note": "Click branch nodes to fold/unfold tracks and inspect synthesis notes."
}
\`\`\`

1. **2026–2028 (Existing Fleet Restarts & Uprates):** Three Mile Island Unit 1 (**835 MW**), Palisades (**800 MW**), and roughly **1.1 GW** of thermal uprates represent the only near-term net-new firm nuclear capacity inside the decade [ev-8].
2. **2030–2032 (U.S. First-of-a-Kind SMRs):** U.S. NRC licensing milestones for Hermes and commercial multi-module pipelines (Kairos Power, X-energy, TerraPower) target initial commercial operation in **2030–2032** [ev-3].
3. **2031–2033 (European SMRs):** Rolls-Royce SMR (UK/Czechia) and NUWARD (France) target first grid connection in **2031–2033**, ruling out pre-2030 European SMR contribution [ev-9].

> **Counter-Evidence & Risk Caveat:** Forecasts assuming SMRs will supply material (>10%) AI baseload before 2030 are contradicted by both U.S. NRC [ev-3] and European WNA [ev-9] licensing schedules. Over-indexing capital on pre-2030 SMR deliveries without interim flexible-load agreements exposes operators to multi-year stranded silicon risk.

## 05. Strategic Recommendations (2026–2030)

- **Pair every >100 MW interconnection filing with 15% curtailable training capacity:** Leverage ENTSO-E peak-shaving telemetry [ev-5] and ERCOT connect-and-manage benchmarks [ev-7] to cut energization waits by 2+ years.
- **Anchor 2027–2029 firm baseload on brownfield restarts and uprates:** Lock near-term power via existing-site restarts while structuring SMR offtake agreements explicitly for **2030–2033** fleet ramp [ev-3] [ev-8] [ev-9].
- **Adopt FERC standby tariff transparency upfront:** Pre-price network backup obligations in co-location filings to avoid protracted ratepayer disputes [ev-10].

## 06. Grounded Reference Ledger

- **[ev-1]** IEA Energy and AI Outlook (2026 Update) — https://www.iea.org/reports/energy-and-ai-2026
- **[ev-2]** U.S. Regional Transmission Interconnection Queue Report 2026 — https://www.ferc.gov/interconnection-queue-metrics-2026
- **[ev-3]** U.S. NRC Advanced Reactor & SMR Licensing Tracker (Q4 2026) — https://www.nrc.gov/reactors/new-reactors/smr/licensing-tracker-2026.html
- **[ev-4]** DOE Office of Nuclear Energy: Hyperscale Offtake & Restart Commitments — https://www.energy.gov/ne/articles/hyperscale-nuclear-offtake-review-2026
- **[ev-5]** ENTSO-E System Adequacy & Flexible AI Compute Workloads (2026) — https://www.entsoe.eu/publications/system-adequacy-ai-loads-2026
- **[ev-6]** IEA Scenario Sensitivity: Base vs. Accelerated AI Compute Load (2024–2030) — https://www.iea.org/data-and-statistics/charts/global-data-centre-electricity-scenarios-2026
- **[ev-7]** Regional Large-Load Queue Comparison: ERCOT, PJM, MISO, CAISO & EirGrid (2026) — https://www.ercot.com/gridinfo/resource/large-flexible-load-queue-2026
- **[ev-8]** U.S. EIA Analysis: Commercial Nuclear Restarts & Uprates Through 2028 — https://www.eia.gov/todayinenergy/detail.php?id=nuclear-restarts-2026
- **[ev-9]** World Nuclear Association: European SMR Licensing & Grid Connection Tracker (2026) — https://www.world-nuclear.org/information-library/smr-europe-2026
- **[ev-10]** FERC Technical Conference & Co-Location Tariff Guidance (2026) — https://www.ferc.gov/news-events/news/co-location-tariff-framework-2026
`;

  const flagshipChat: ChatMessage[] = [
    {
      id: 'chat-1',
      role: 'user',
      text: 'Research global AI data-center power constraints (2026–2030), regional grid interconnection bottlenecks, flexible workload mitigation, and nuclear SMR licensing timelines. Synthesize an executive report with verifiable citations.',
      timestamp: t(0),
      model: 'gemini-4-hydrogen',
      thinkingLevel: 'HIGH',
    },
    {
      id: 'chat-2',
      role: 'assistant',
      text: 'Your full report **AI Data-Center Grid Capacity & SMR Deployment (2026–2030)** is ready on the right (10 grounded sources · 6 pages deep-read · 2 interactive charts · 1 architecture diagram).\n\nThe council explored three connected sub-topics—global demand & regional grid queues, European flexible-load peak shaving, and U.S./EU nuclear SMR timelines—anchored to a single thesis: grid delivery governs 2026–2030 AI capacity while commercial SMRs ramp post-2030.\n\nInspect the interactive charts, click any node in the delivery architecture diagram, click any publisher citation to open the Source Dossier, or edit directly in place.',
      timestamp: t(13),
      model: 'gemini-4-hydrogen',
      thinkingLevel: 'HIGH',
      stage: 'done',
      reportUpdated: true,
      researchStats: {
        sourcesIndexed: 10,
        pagesDeepRead: 6,
        gapFillRuns: 2,
        providersUsed: ['google_search', 'tavily', 'perplexity', 'tinyfish', 'brave', 'exa', 'firecrawl', 'xai'],
        imagesFound: 0,
        elapsedMs: 14200,
      },
      thinkingSummary:
        'Decomposed the multi-topic brief into 3 parallel research tracks plus a mid-run European SMR verification wave, anchoring every quantitative chart and delivery architecture node to verified 2026 primary sources.',
      topicPlan: {
        mainThesis:
          'Frontier AI expansion through 2030 is governed by electrical grid delivery; near-term relief comes from restarts and flexible compute while commercial SMRs ramp in 2030–2033.',
        branches: [
          {
            id: 'b-grid',
            topic: 'Global Demand & Regional Transmission Queues',
            subtopics: ['IEA 2024–2030 TWh scenarios', 'ERCOT vs. PJM/MISO/EirGrid wait times', 'FERC co-location rules'],
            assignedScout: 'scout-grid',
            providerHint: 'google_search',
            status: 'synthesized',
          },
          {
            id: 'b-flex',
            topic: 'Flexible AI Workload Mitigation',
            subtopics: ['ENTSO-E 12%–18% peak-shaving pilots', 'Checkpoint deferral', 'Interruptible compute tariffs'],
            assignedScout: 'scout-grid',
            providerHint: 'firecrawl',
            status: 'synthesized',
          },
          {
            id: 'b-smr',
            topic: 'Nuclear Restarts & U.S./EU SMR Licensing',
            subtopics: ['6.5+ GW hyperscaler offtakes', 'TMI-1 & Palisades 2026–2028 restarts', 'NRC 2030–2032 & EU 2031–2033 windows'],
            assignedScout: 'scout-smr',
            providerHint: 'tinyfish',
            status: 'synthesized',
          },
        ],
      },
    },
  ];

  const session: CouncilSession = {
    id: 'ai-grid-2026',
    title: 'AI Data-Center Grid Capacity & SMR Deployment (2026–2030)',
    researchBrief:
      'Produce an evidence-backed research brief analyzing global AI data-center power growth (2026–2030), regional transmission interconnection bottlenecks, flexible workload mitigation, and commercial nuclear SMR deployment timelines with strict claim-by-claim citation verification.',
    status: 'active',
    orchestrationStage: 'done',
    createdAt: t(0),
    updatedAt: t(13),
    defaultModel: 'gemini-4-hydrogen',
    defaultThinkingLevel: 'HIGH',
    boardSeq: 13,
    chat: flagshipChat,
    report: {
      title: 'AI Data-Center Grid Capacity & SMR Deployment (2026–2030)',
      markdown: flagshipReportMarkdown,
      updatedAt: t(13),
      revision: 1,
      wordCount: countMarkdownWords(flagshipReportMarkdown),
      editedByUser: false,
    },
    channels: [
      { name: 'main', topic: 'Council decisions, cross-area asks, and final sign-off', createdBy: 'coordinator', createdAt: t(0), archived: false },
      { name: 'sources', topic: 'Primary source retrieval across Google Search, TinyFish, Brave, Exa & Firecrawl', createdBy: 'coordinator', createdAt: t(0), archived: false },
      { name: 'drafting', topic: 'Isolated manuscript section authoring and handoffs', createdBy: 'coordinator', createdAt: t(0), archived: false },
      { name: 'verification', topic: 'Adversarial claim-to-snippet citation auditing', createdBy: 'coordinator', createdAt: t(0), archived: false },
    ],
    members: [
      {
        name: 'coordinator',
        chessPiece: 'king',
        role: 'coordinator',
        title: 'Council Chair',
        brief: 'Pull configured API-key models, allocate optimal sub-agent models, decompose the research brief into isolated workstreams, and orchestrate final synthesis & verification.',
        state: 'waiting',
        model: 'gemini-4-hydrogen',
        modelRationale: 'Primary frontier reasoning model from configured API pool for orchestration & decomposition',
        channels: ['main', 'sources', 'drafting', 'verification'],
        ownedSections: [],
        workspace: 'inherit',
        wakeMode: 'mentions',
        waitSince: 13,
        lastReadSeq: 13,
        lastPostSeq: 8,
        lastPostTime: t(9),
        addedBy: 'user',
        addedAt: t(0),
        turnCount: 4,
        conversation: [
          {
            id: 'c1',
            timestamp: t(0),
            role: 'user',
            kind: 'dispatch',
            title: 'Research brief from user',
            parentAgent: 'user',
            model: 'gemini-4-hydrogen',
            text: 'Analyze global AI data-center power constraints (2026–2030), regional grid interconnection bottlenecks, flexible workload mitigation, and commercial nuclear SMR timelines across North America and Europe.',
          },
          {
            id: 'c2',
            timestamp: t(0),
            role: 'assistant',
            kind: 'thinking',
            title: 'Decomposed brief & thesis',
            model: 'gemini-4-hydrogen',
            durationMs: 2400,
            thinkingText:
              'This brief spans two distinct empirical domains that should not be conflated: (1) near-term transmission queues, IEA 2024–2030 TWh trajectories, and European flexible compute curtailment; and (2) nuclear restarts (2026–2028) vs. post-2030 commercial SMR licensing timelines in both the U.S. (NRC) and Europe (WNA/Rolls-Royce/NUWARD). I will split source retrieval across two parallel scouts (scout-grid and scout-smr), enforce section ownership locks for author-exec and author-policy, and assign an independent adversarial auditor.',
            text: 'Locked central thesis: grid delivery governs 2026–2030 AI capacity while commercial SMRs ramp post-2030. Created parallel tracks for scout-grid and scout-smr.',
          },
          {
            id: 'c3',
            timestamp: t(0),
            role: 'assistant',
            kind: 'model_selection',
            title: 'Assigned models from configured API pool (3 callable)',
            model: 'gemini-4-hydrogen',
            text: 'Pulled 3 callable models from configured API keys and distributed them across 8 sub-agents: frontier synthesis on author-exec/author-policy, fast parallel retrieval on scouts, and dedicated verification on auditor.',
            modelPool: [
              { id: 'gemini-4-hydrogen', shortLabel: 'Gemini 4 Hydrogen', provider: 'gemini', tier: 'default' },
              { id: 'gemini-3.1-flash-lite', shortLabel: 'Gemini 3.1 Flash Lite', provider: 'gemini', tier: 'fast' },
              { id: 'gemini-2.5-flash', shortLabel: 'Gemini 2.5 Flash', provider: 'gemini', tier: 'default' },
            ],
            modelAssignments: [
              {
                agentName: 'coordinator',
                role: 'coordinator',
                model: 'gemini-4-hydrogen',
                shortLabel: 'Gemini 4 Hydrogen',
                provider: 'gemini',
                rationale: 'Top configured reasoning model for thesis planning & sub-agent routing',
              },
              {
                agentName: 'scout-grid',
                role: 'scout',
                model: 'gemini-3.1-flash-lite',
                shortLabel: 'Gemini 3.1 Flash Lite',
                provider: 'gemini',
                rationale: 'High-throughput model for parallel web search & full-page extraction',
              },
              {
                agentName: 'scout-smr',
                role: 'scout',
                model: 'gemini-2.5-flash',
                shortLabel: 'Gemini 2.5 Flash',
                provider: 'gemini',
                rationale: 'Balanced secondary configured model to diversify parallel retrieval',
              },
              {
                agentName: 'author-exec',
                role: 'author',
                model: 'gemini-4-hydrogen',
                shortLabel: 'Gemini 4 Hydrogen',
                provider: 'gemini',
                rationale: 'Top synthesis model for executive brief & grid analytics chapters',
              },
              {
                agentName: 'author-policy',
                role: 'author',
                model: 'gemini-4-hydrogen',
                shortLabel: 'Gemini 4 Hydrogen',
                provider: 'gemini',
                rationale: 'Shared top synthesis model for NRC/EU SMR regulatory analysis',
              },
              {
                agentName: 'auditor',
                role: 'auditor',
                model: 'gemini-2.5-flash',
                shortLabel: 'Gemini 2.5 Flash',
                provider: 'gemini',
                rationale: 'Distinct configured model from lead authors for independent claim verification',
              },
              {
                agentName: 'monitor',
                role: 'monitor',
                model: 'gemini-3.1-flash-lite',
                shortLabel: 'Gemini 3.1 Flash Lite',
                provider: 'gemini',
                rationale: 'Lightweight daemon model for stall & quota telemetry',
              },
              {
                agentName: 'narrator',
                role: 'narrator',
                model: 'gemini-3.1-flash-lite',
                shortLabel: 'Gemini 3.1 Flash Lite',
                provider: 'gemini',
                rationale: 'Fast structured observer maintaining atomic overview state',
              },
            ],
          },
          {
            id: 'c4',
            timestamp: t(9),
            role: 'assistant',
            kind: 'processing',
            title: 'Dispatched drafting & adversarial audit',
            model: 'gemini-4-hydrogen',
            text: 'Received 10 grounded sources from scout-grid and scout-smr (6 full pages deep-read). Assigned section locks to author-exec and author-policy with mandatory handoff to auditor.',
          },
          {
            id: 'c5',
            timestamp: t(13),
            role: 'assistant',
            kind: 'handoff',
            title: 'Delivered audited report to Report Studio',
            model: 'gemini-4-hydrogen',
            durationMs: 14200,
            handoffTarget: 'Report Studio',
            handoffArtifactTitle: 'AI Data-Center Grid Capacity & SMR Deployment (2026–2030)',
            handoffReportMarkdown:
              '- **Sources indexed:** 10 primary sources (6 full pages deep-read)\n- **Interactive visuals:** 2 ECharts quantitative charts, 1 ELK-routed React Flow architecture, 1 collapsible Markmap taxonomy\n- **Audit ledger:** 4/5 verified claims; 1 European SMR scope item flagged for review',
            text: 'Published grounded 908-word dossier with interactive visuals and full citation audit ledger.',
          },
        ],
      },
      {
        name: 'scout-grid',
        chessPiece: 'knight',
        role: 'scout',
        title: 'Grid & Load Scout',
        parentAgent: 'coordinator',
        modelRationale: 'High-throughput configured model for parallel demand, queue & flexibility retrieval',
        brief: 'Retrieve 2026 IEA demand forecasts, FERC/PJM/ERCOT/EirGrid interconnection metrics, FERC co-location tariff rules, and ENTSO-E peak-shaving pilots.',
        state: 'waiting',
        model: 'gemini-3.1-flash-lite',
        channels: ['sources'],
        ownedSections: [],
        workspace: 'inherit',
        wakeMode: 'mentions',
        waitSince: 13,
        lastReadSeq: 13,
        lastPostSeq: 5,
        lastPostTime: t(7),
        addedBy: 'coordinator',
        addedAt: t(0),
        turnCount: 5,
        conversation: [
          {
            id: 'sg-dispatch',
            timestamp: t(0),
            role: 'user',
            kind: 'dispatch',
            title: 'Assignment from coordinator',
            parentAgent: 'coordinator',
            model: 'gemini-3.1-flash-lite',
            text: 'Investigate Global Demand & Regional Transmission Queues + Flexible AI Workload Mitigation: gather 2026 IEA Base vs. Accelerated TWh scenarios, U.S./EU queue wait times, FERC co-location guidance, and ENTSO-E curtailment telemetry.',
          },
          {
            id: 'sg-think',
            timestamp: t(1),
            role: 'assistant',
            kind: 'thinking',
            title: 'Planning retrieval queries',
            model: 'gemini-3.1-flash-lite',
            durationMs: 1120,
            thinkingText:
              'Need institutional quantitative tables rather than commentary. I will query IEA 2026 demand scenarios (Base vs. Accelerated AI), FERC/ERCOT/EirGrid regional queue benchmarks in years, FERC >100 MW behind-the-meter tariff rules, and ENTSO-E 2026 European checkpoint deferral pilot results, then deep-read the primary pages.',
            text: 'Running 4 targeted multi-provider web searches across Google Search, Tavily, Brave, Perplexity, and Firecrawl.',
          },
          {
            id: 'sg-search-1',
            timestamp: t(2),
            role: 'tool',
            kind: 'search',
            title: 'Searched IEA 2026 data-center electricity scenarios',
            model: 'gemini-3.1-flash-lite',
            toolName: 'research_search',
            toolArgs: { provider: 'google_search', query: 'IEA 2026 global data center electricity demand 2030 forecast TWh' },
            searchQuery: 'IEA 2026 global data center electricity demand 2030 forecast TWh',
            searchProvider: 'google_search',
            durationMs: 840,
            searchResults: [
              {
                title: 'IEA Energy and AI Outlook (2026 Update)',
                url: 'https://www.iea.org/reports/energy-and-ai-2026',
                domain: 'iea.org',
                snippet: 'Global data-center electricity consumption projected to rise from ~415 TWh in 2024 to ~945 TWh by 2030 under Base Case.',
                evidenceId: 'ev-1',
              },
              {
                title: 'IEA Scenario Sensitivity: Base vs. Accelerated AI Compute Load (2024–2030)',
                url: 'https://www.iea.org/data-and-statistics/charts/global-data-centre-electricity-scenarios-2026',
                domain: 'iea.org',
                snippet: 'Accelerated AI High-Demand reaches 685 TWh (2026), 910 TWh (2028), and 1,210 TWh by 2030.',
                evidenceId: 'ev-6',
              },
            ],
            text: 'Indexed 2 primary IEA sources ([ev-1], [ev-6]) in 840ms.',
          },
          {
            id: 'sg-search-2',
            timestamp: t(4),
            role: 'tool',
            kind: 'search',
            title: 'Searched regional large-load transmission queues & tariffs',
            model: 'gemini-3.1-flash-lite',
            toolName: 'research_search',
            toolArgs: { provider: 'brave', query: 'FERC PJM MISO ERCOT EirGrid large load interconnection queue wait times 2026' },
            searchQuery: 'FERC PJM MISO ERCOT EirGrid large load interconnection queue wait times 2026',
            searchProvider: 'brave',
            durationMs: 960,
            searchResults: [
              {
                title: 'U.S. Regional Transmission Interconnection Queue Report 2026',
                url: 'https://www.ferc.gov/interconnection-queue-metrics-2026',
                domain: 'ferc.gov',
                snippet: 'Median PJM and MISO large-load timelines reached 4.2 to 5.1 years in 2026.',
                evidenceId: 'ev-2',
              },
              {
                title: 'Regional Large-Load Queue Comparison: ERCOT, PJM, MISO, CAISO & EirGrid (2026)',
                url: 'https://www.ercot.com/gridinfo/resource/large-flexible-load-queue-2026',
                domain: 'ercot.com',
                snippet: 'ERCOT fast-track flexible connections averaged 2.6 years vs. 5.8 years in Dublin/EirGrid.',
                evidenceId: 'ev-7',
              },
              {
                title: 'FERC Technical Conference & Co-Location Tariff Guidance (2026)',
                url: 'https://www.ferc.gov/news-events/news/co-location-tariff-framework-2026',
                domain: 'ferc.gov',
                snippet: 'Standardized standby network cost disclosure rules for behind-the-meter co-location >100 MW.',
                evidenceId: 'ev-10',
              },
            ],
            text: 'Indexed 3 regional transmission & tariff sources ([ev-2], [ev-7], [ev-10]) in 960ms.',
          },
          {
            id: 'sg-read',
            timestamp: t(6),
            role: 'tool',
            kind: 'page_read',
            title: 'Read 4 full pages (~10,700 words)',
            model: 'gemini-3.1-flash-lite',
            toolName: 'deep_read_pages',
            durationMs: 1850,
            pagesRead: [
              {
                title: 'ENTSO-E System Adequacy & Flexible AI Compute Workloads (2026)',
                url: 'https://www.entsoe.eu/publications/system-adequacy-ai-loads-2026',
                domain: 'entsoe.eu',
                wordCount: 3120,
                excerpt: 'Across 14 participating hyperscale campuses in Dublin, Stockholm, and Frankfurt, automated checkpoint deferral reduced peak evening ramp draw by 12% to 18% without breaching inference SLAs.',
                evidenceId: 'ev-5',
              },
              {
                title: 'IEA Scenario Sensitivity: Base vs. Accelerated AI Compute Load (2024–2030)',
                url: 'https://www.iea.org/data-and-statistics/charts/global-data-centre-electricity-scenarios-2026',
                domain: 'iea.org',
                wordCount: 2480,
                excerpt: 'Divergence between Base Case (610 TWh in 2026; 945 TWh in 2030) and Accelerated AI Case (685 TWh in 2026; 1,210 TWh in 2030) hinges on inference efficiency vs. frontier cluster buildout.',
                evidenceId: 'ev-6',
              },
              {
                title: 'Regional Large-Load Queue Comparison: ERCOT, PJM, MISO, CAISO & EirGrid (2026)',
                url: 'https://www.ercot.com/gridinfo/resource/large-flexible-load-queue-2026',
                domain: 'ercot.com',
                wordCount: 2890,
                excerpt: 'Connect-and-manage tariff pathways in ERCOT cut median energization timelines to 2.6 years for interruptible loads, contrasting sharply with Dublin/EirGrid (>5.8 years).',
                evidenceId: 'ev-7',
              },
              {
                title: 'FERC Technical Conference & Co-Location Tariff Guidance (2026)',
                url: 'https://www.ferc.gov/news-events/news/co-location-tariff-framework-2026',
                domain: 'ferc.gov',
                wordCount: 2210,
                excerpt: 'Regulators clarified that co-located clusters relying on the bulk grid for backup reliability must carry transparent standby network service tariffs.',
                evidenceId: 'ev-10',
              },
            ],
            text: 'Deep-read 4 full institutional pages (~10,700 words) to extract exact quantitative series for charts and tables.',
          },
          {
            id: 'sg-handoff',
            timestamp: t(7),
            role: 'assistant',
            kind: 'handoff',
            title: 'Submitted report to coordinator',
            model: 'gemini-3.1-flash-lite',
            handoffTarget: 'coordinator',
            handoffArtifactTitle: 'Grid Demand, Transmission Queues & Flexible Compute Dossier (6 sources)',
            handoffReportMarkdown:
              '- **[ev-1] [ev-6]** IEA 2024–2030 trajectory: 415 TWh → 945 TWh (Base) / 1,210 TWh (Accelerated AI)\n- **[ev-2] [ev-7]** 2026 median large-load queue waits: ERCOT 2.6 yr, MISO 4.2 yr, CAISO 4.6 yr, PJM 5.1 yr, EirGrid Dublin 5.8 yr\n- **[ev-5]** ENTSO-E 14-campus pilot verified 12%–18% evening substation peak trim via training checkpoint deferral\n- **[ev-10]** FERC >100 MW behind-the-meter standby tariff disclosure rules',
            text: 'Submitted 6 grounded sources ([ev-1], [ev-2], [ev-5], [ev-6], [ev-7], [ev-10]) to coordinator in #sources (#5).',
          },
        ],
      },
      {
        name: 'scout-smr',
        chessPiece: 'knight',
        role: 'scout',
        title: 'Nuclear SMR Scout',
        parentAgent: 'coordinator',
        modelRationale: 'Balanced secondary configured model to run parallel nuclear & licensing retrieval',
        brief: 'Track 2026 NRC Part 53 / Hermes milestones, brownfield reactor restarts (TMI-1, Palisades), hyperscaler nuclear offtake commitments, and European SMR licensing windows.',
        state: 'waiting',
        model: 'gemini-2.5-flash',
        channels: ['sources'],
        ownedSections: [],
        workspace: 'inherit',
        wakeMode: 'mentions',
        waitSince: 13,
        lastReadSeq: 13,
        lastPostSeq: 6,
        lastPostTime: t(8),
        addedBy: 'coordinator',
        addedAt: t(0),
        turnCount: 5,
        conversation: [
          {
            id: 'ss-dispatch',
            timestamp: t(0),
            role: 'user',
            kind: 'dispatch',
            title: 'Assignment from coordinator',
            parentAgent: 'coordinator',
            model: 'gemini-2.5-flash',
            text: 'Investigate Nuclear Restarts & U.S./EU SMR Licensing: verify hyperscaler nuclear GW commitments, TMI-1 & Palisades 2026–2028 restart capacities, U.S. NRC 2030–2032 timelines, and European SMR grid connection dates.',
          },
          {
            id: 'ss-think',
            timestamp: t(4),
            role: 'assistant',
            kind: 'thinking',
            title: 'Separating near-term restarts from FOAK SMRs',
            model: 'gemini-2.5-flash',
            durationMs: 980,
            thinkingText:
              'Corporate press releases often blend 2027–2028 brownfield reactor restarts with 2030+ first-of-a-kind SMR pipelines into a single GW headline. I must pull primary NRC licensing trackers, DOE offtake reviews, EIA brownfield restart capacities (MW), and WNA European SMR schedules so authors keep the 2026–2028 bridge strictly distinct from post-2030 SMRs.',
            text: 'Executing 3 parallel searches across TinyFish, Exa, and xAI for U.S. and European nuclear schedules.',
          },
          {
            id: 'ss-search-1',
            timestamp: t(5),
            role: 'tool',
            kind: 'search',
            title: 'Searched NRC Part 53 & DOE nuclear offtake trackers',
            model: 'gemini-2.5-flash',
            toolName: 'research_search',
            toolArgs: { provider: 'tinyfish', query: 'NRC Part 53 SMR commercial licensing milestones Kairos TerraPower X-energy 2026' },
            searchQuery: 'NRC Part 53 SMR commercial licensing milestones Kairos TerraPower X-energy 2026',
            searchProvider: 'tinyfish',
            durationMs: 1180,
            searchResults: [
              {
                title: 'U.S. NRC Advanced Reactor & SMR Licensing Tracker (Q4 2026)',
                url: 'https://www.nrc.gov/reactors/new-reactors/smr/licensing-tracker-2026.html',
                domain: 'nrc.gov',
                snippet: 'Commercial multi-module SMR deployments from Kairos Power, X-energy, and TerraPower target 2030–2032.',
                evidenceId: 'ev-3',
              },
              {
                title: 'DOE Office of Nuclear Energy: Hyperscale Offtake & Restart Commitments',
                url: 'https://www.energy.gov/ne/articles/hyperscale-nuclear-offtake-review-2026',
                domain: 'energy.gov',
                snippet: 'Contracted and optioned U.S. hyperscaler nuclear capacity surpassed 6.5 GW by late 2026.',
                evidenceId: 'ev-4',
              },
            ],
            text: 'Indexed U.S. regulatory & offtake sources ([ev-3], [ev-4]) in 1,180ms.',
          },
          {
            id: 'ss-read',
            timestamp: t(7),
            role: 'tool',
            kind: 'page_read',
            title: 'Read 2 full pages (~4,680 words)',
            model: 'gemini-2.5-flash',
            toolName: 'deep_read_pages',
            durationMs: 1410,
            pagesRead: [
              {
                title: 'U.S. EIA Analysis: Commercial Nuclear Restarts & Uprates Through 2028',
                url: 'https://www.eia.gov/todayinenergy/detail.php?id=nuclear-restarts-2026',
                domain: 'eia.gov',
                wordCount: 1940,
                excerpt: 'Three Mile Island Unit 1 (835 MW) and Palisades (800 MW) plus 1.1 GW of existing-fleet thermal uprates reuse legacy high-voltage interconnects inside 2026–2028.',
                evidenceId: 'ev-8',
              },
              {
                title: 'World Nuclear Association: European SMR Licensing & Grid Connection Tracker (2026)',
                url: 'https://www.world-nuclear.org/information-library/smr-europe-2026',
                domain: 'world-nuclear.org',
                wordCount: 2740,
                excerpt: 'Rolls-Royce SMR (UK/Czechia) and NUWARD (France) target first-of-a-kind grid connection in 2031–2033; zero commercial European SMR delivery before 2031.',
                evidenceId: 'ev-9',
              },
            ],
            text: 'Verified brownfield restart capacities (2.7+ GW by 2028) and confirmed EU SMR grid connection window (2031–2033).',
          },
          {
            id: 'ss-handoff',
            timestamp: t(8),
            role: 'assistant',
            kind: 'handoff',
            title: 'Submitted report to coordinator',
            model: 'gemini-2.5-flash',
            handoffTarget: 'coordinator',
            handoffArtifactTitle: 'Nuclear Restarts & Transatlantic SMR Licensing Dossier (4 sources)',
            handoffReportMarkdown:
              '- **[ev-4]** >6.5 GW hyperscaler nuclear capacity contracted/optioned by Q4 2026\n- **[ev-8]** 2026–2028 brownfield bridge: TMI-1 (835 MW) + Palisades (800 MW) + 1.1 GW fleet uprates\n- **[ev-3]** U.S. commercial Gen-IV SMRs (Kairos, X-energy, TerraPower) target 2030–2032 COD\n- **[ev-9]** European SMRs (Rolls-Royce SMR, NUWARD) target 2031–2033 COD',
            text: 'Submitted 4 grounded nuclear & licensing sources ([ev-3], [ev-4], [ev-8], [ev-9]) to coordinator in #sources (#6).',
          },
        ],
      },
      {
        name: 'author-exec',
        chessPiece: 'rook',
        role: 'author',
        title: 'Executive & Grid Author',
        parentAgent: 'coordinator',
        modelRationale: 'Top configured synthesis model for executive brief, quantitative tables & charts',
        brief: 'Own sections/executive-summary.md and sections/grid-interconnection.md. Cite [ev-*] inline and hand off to auditor.',
        state: 'waiting',
        model: 'gemini-4-hydrogen',
        channels: ['drafting'],
        ownedSections: ['executive-summary', 'grid-interconnection'],
        workspace: 'section_lock',
        wakeMode: 'mentions',
        waitSince: 13,
        lastReadSeq: 12,
        lastPostSeq: 9,
        lastPostTime: t(11),
        addedBy: 'coordinator',
        addedAt: t(0),
        turnCount: 4,
        conversation: [
          {
            id: 'ae-dispatch',
            timestamp: t(9),
            role: 'user',
            kind: 'dispatch',
            title: 'Assignment from coordinator',
            parentAgent: 'coordinator',
            model: 'gemini-4-hydrogen',
            text: 'Draft sections/executive-summary.md and sections/grid-interconnection.md using scout dossiers #5 and #6. Cite [ev-*] inline and pair key series with grounded ECharts visuals. Hand off to @auditor.',
          },
          {
            id: 'ae-think',
            timestamp: t(10),
            role: 'assistant',
            kind: 'thinking',
            title: 'Structuring quantitative narrative & charts',
            model: 'gemini-4-hydrogen',
            durationMs: 1920,
            thinkingText:
              'I will anchor Section 01 on the IEA 415 → 945 / 1,210 TWh divergence ([ev-1], [ev-6]) paired with a grouped ECharts bar chart, then pivot directly in Section 02 to the regional queue dispersion (ERCOT 2.6 yr vs. PJM 5.1 yr and EirGrid 5.8 yr, [ev-2], [ev-7]) and ENTSO-E 12%–18% curtailment mitigation ([ev-5]). Every number in the chart JSON must match the exact evidence snippets.',
            text: 'Locked section structure and verified chart series alignment against [ev-1], [ev-2], [ev-5], [ev-6], [ev-7].',
          },
          {
            id: 'ae-proc',
            timestamp: t(11),
            role: 'tool',
            kind: 'processing',
            title: 'Compiled locked manuscript chapters',
            model: 'gemini-4-hydrogen',
            toolName: 'write_section',
            toolArgs: { slugs: ['executive-summary', 'grid-interconnection'] },
            text: 'Drafted executive-summary.md (164w) and grid-interconnection.md (148w) plus 2 ECharts specifications and comparative benchmark table.',
          },
          {
            id: 'ae-handoff',
            timestamp: t(11),
            role: 'assistant',
            kind: 'handoff',
            title: 'Submitted chapters to auditor & coordinator',
            model: 'gemini-4-hydrogen',
            handoffTarget: 'auditor',
            handoffArtifactTitle: 'Sections 01 & 02 (Executive Summary + Grid Bottlenecks)',
            handoffReportMarkdown:
              '- **01. Executive Summary & Synthesis** (164w · cites [ev-1], [ev-2], [ev-4], [ev-6])\n- **02. Grid Bottlenecks & Flexible Load Mitigation** (148w · cites [ev-2], [ev-5], [ev-7], [ev-10])\n- **Grounded visuals:** Global Demand Trajectory ECharts + Regional Queue Dispersion ECharts',
            text: 'Handed off Sections 01 & 02 to @auditor in #drafting (#9) for claim-by-claim citation verification.',
          },
        ],
      },
      {
        name: 'author-policy',
        chessPiece: 'rook',
        role: 'author',
        title: 'SMR Policy Author',
        parentAgent: 'coordinator',
        modelRationale: 'Shared top configured synthesis model for nuclear & regulatory timeline chapter',
        brief: 'Own sections/smr-regulatory-timeline.md exclusively. Separate 2027–2028 restarts from post-2030 SMRs.',
        state: 'waiting',
        model: 'gemini-4-hydrogen',
        channels: ['drafting'],
        ownedSections: ['smr-regulatory-timeline'],
        workspace: 'section_lock',
        wakeMode: 'mentions',
        waitSince: 13,
        lastReadSeq: 13,
        lastPostSeq: 10,
        lastPostTime: t(11),
        addedBy: 'coordinator',
        addedAt: t(0),
        turnCount: 4,
        conversation: [
          {
            id: 'ap-dispatch',
            timestamp: t(9),
            role: 'user',
            kind: 'dispatch',
            title: 'Assignment from coordinator',
            parentAgent: 'coordinator',
            model: 'gemini-4-hydrogen',
            text: 'Draft sections/smr-regulatory-timeline.md using #6 ([ev-3], [ev-4], [ev-8], [ev-9]). Maintain strict separation between 2026–2028 brownfield restarts and 2030–2033 commercial SMRs. Hand off to @auditor.',
          },
          {
            id: 'ap-think',
            timestamp: t(10),
            role: 'assistant',
            kind: 'thinking',
            title: 'Mapping bridge architecture & licensing horizons',
            model: 'gemini-4-hydrogen',
            durationMs: 1640,
            thinkingText:
              'Need to make the physical delivery gap unmistakable: brownfield restarts (TMI-1 835 MW, Palisades 800 MW, 1.1 GW uprates) arrive in 2026–2028 via legacy interconnects, whereas NRC-tracked U.S. SMRs land in 2030–2032 and EU SMRs in 2031–2033. I will also build the ELK-routed React Flow bridge architecture and collapsible Markmap taxonomy.',
            text: 'Structured three-horizon timeline and grounded causal delivery diagram.',
          },
          {
            id: 'ap-proc',
            timestamp: t(11),
            role: 'tool',
            kind: 'processing',
            title: 'Compiled Section 03 & delivery visuals',
            model: 'gemini-4-hydrogen',
            toolName: 'write_section',
            toolArgs: { slug: 'smr-regulatory-timeline' },
            text: 'Drafted smr-regulatory-timeline.md (152w) citing [ev-3], [ev-4], [ev-8], [ev-9] alongside interactive delivery flow and taxonomy.',
          },
          {
            id: 'ap-handoff',
            timestamp: t(11),
            role: 'assistant',
            kind: 'handoff',
            title: 'Submitted chapter to auditor & coordinator',
            model: 'gemini-4-hydrogen',
            handoffTarget: 'auditor',
            handoffArtifactTitle: 'Section 03 (Nuclear SMR Licensing & Deployment Horizon)',
            handoffReportMarkdown:
              '- **03. Nuclear SMR Licensing & Deployment Horizon** (152w · cites [ev-3], [ev-4], [ev-8], [ev-9])\n- **Interactive visuals:** 2026–2032 Delivery Architecture (React Flow + ELK) & Transatlantic Mitigation Taxonomy (Markmap)',
            text: 'Handed off Section 03 to @auditor in #drafting (#10) for adversarial verification.',
          },
        ],
      },
      {
        name: 'auditor',
        chessPiece: 'bishop',
        role: 'auditor',
        title: 'Citation Auditor',
        parentAgent: 'coordinator',
        modelRationale: 'Distinct configured model from lead authors for independent adversarial verification',
        brief: 'Verify every inline [ev-*] claim against raw retrieved snippets. Report defects to authors; never edit section files directly.',
        state: 'waiting',
        model: 'gemini-2.5-flash',
        channels: ['verification', 'drafting'],
        ownedSections: [],
        workspace: 'inherit',
        wakeMode: 'mentions',
        waitSince: 13,
        lastReadSeq: 13,
        lastPostSeq: 13,
        lastPostTime: t(13),
        addedBy: 'coordinator',
        addedAt: t(0),
        turnCount: 4,
        conversation: [
          {
            id: 'au-dispatch',
            timestamp: t(11),
            role: 'user',
            kind: 'dispatch',
            title: 'Audit request from coordinator & authors',
            parentAgent: 'coordinator',
            model: 'gemini-2.5-flash',
            text: 'Adversarially verify every inline [ev-*] claim across executive-summary.md, grid-interconnection.md, and smr-regulatory-timeline.md against verbatim retrieved snippets and deep-read page excerpts.',
          },
          {
            id: 'au-think',
            timestamp: t(12),
            role: 'assistant',
            kind: 'thinking',
            title: 'Cross-checking claims against primary snippets',
            model: 'gemini-2.5-flash',
            durationMs: 1750,
            thinkingText:
              'Comparing quantitative figures verbatim: IEA 945 TWh (ev-1), DOE >6.5 GW (ev-4), FERC PJM/MISO 4.2–5.1 yr (ev-2), and ENTSO-E 12%–18% peak shaving (ev-5) all match primary sources cleanly. However, Section 03 cites [ev-3] (U.S. NRC tracker) when framing global/European pre-2030 SMR timelines—that geographic scope extrapolation must be flagged until explicitly paired with [ev-9].',
            text: 'Completed independent claim-vs-snippet cross-check across all 3 manuscript sections.',
          },
          {
            id: 'au-checks',
            timestamp: t(13),
            role: 'assistant',
            kind: 'audit_check',
            title: 'Audited 5 claims (4 verified, 1 needs scope review)',
            model: 'gemini-2.5-flash',
            durationMs: 1750,
            auditItems: citations.map((c) => ({
              claimText: c.claimText,
              evidenceId: c.evidenceId,
              verdict: c.verdict,
              note: c.auditorNote,
            })),
            text: 'Verified 4/5 inline citations verbatim; flagged cit-5 on Section 03 for geographic scope narrowing or explicit [ev-9] linkage.',
          },
          {
            id: 'au-handoff',
            timestamp: t(13),
            role: 'assistant',
            kind: 'handoff',
            title: 'Submitted audit verdict to coordinator',
            model: 'gemini-2.5-flash',
            handoffTarget: 'coordinator',
            handoffArtifactTitle: 'Adversarial Citation Audit Ledger (4/5 verified)',
            handoffReportMarkdown:
              '- **CLEARED:** `executive-summary.md` (`cit-1`, `cit-2`) and `grid-interconnection.md` (`cit-3`, `cit-4`)\n- **FLAGGED:** `smr-regulatory-timeline.md` (`cit-5`) — `[ev-3]` covers U.S. NRC licensing only; pair explicitly with `[ev-9]` for European SMR coverage before sign-off.',
            text: 'Submitted audit ledger to @coordinator and @author-policy in #verification (#12, #13).',
          },
        ],
      },
      {
        name: 'monitor',
        chessPiece: 'sentinel',
        role: 'monitor',
        title: 'Stall Monitor',
        parentAgent: 'coordinator',
        modelRationale: 'Lightweight configured model for low-overhead stall & rate-limit telemetry',
        brief: 'Daemon timer watching for deadlocked boards, unaddressed posts, and quota failures. Post only to break a stall.',
        state: 'waiting',
        model: 'gemini-3.1-flash-lite',
        channels: ['main', 'sources', 'drafting', 'verification'],
        ownedSections: [],
        workspace: 'inherit',
        wakeMode: 'mentions',
        waitSince: 13,
        lastReadSeq: 13,
        lastPostSeq: null,
        lastPostTime: null,
        addedBy: 'coordinator',
        addedAt: t(0),
        turnCount: 2,
        conversation: [
          {
            id: 'mo-dispatch',
            timestamp: t(0),
            role: 'user',
            kind: 'dispatch',
            title: 'Assignment from coordinator',
            parentAgent: 'coordinator',
            model: 'gemini-3.1-flash-lite',
            text: 'Monitor board sequence progress on a 180s interval and alert only if an active workstream stalls or encounters quota exhaustion.',
          },
          {
            id: 'mo1',
            timestamp: t(13),
            role: 'system',
            kind: 'processing',
            title: 'Board health check passed (#13)',
            model: 'gemini-3.1-flash-lite',
            text: 'Scheduled daemon cron */3 * * * * (180s interval). All scouts, authors, and auditor completed handoffs cleanly through #13 with zero stalls.',
          },
        ],
      },
      {
        name: 'narrator',
        chessPiece: 'scribe',
        role: 'narrator',
        title: 'Overview Narrator',
        parentAgent: 'coordinator',
        modelRationale: 'Fast configured observer model maintaining atomic overview projection',
        brief: 'Silent observer maintaining atomic view.json and prefs.md. Never calls post_message.',
        state: 'waiting',
        model: 'gemini-3.1-flash-lite',
        channels: ['main', 'sources', 'drafting', 'verification'],
        ownedSections: [],
        workspace: 'inherit',
        wakeMode: 'any',
        waitSince: 13,
        lastReadSeq: 13,
        lastPostSeq: null,
        lastPostTime: null,
        addedBy: 'coordinator',
        addedAt: t(0),
        turnCount: 4,
        conversation: [
          {
            id: 'na-dispatch',
            timestamp: t(0),
            role: 'user',
            kind: 'dispatch',
            title: 'Assignment from coordinator',
            parentAgent: 'coordinator',
            model: 'gemini-3.1-flash-lite',
            text: 'Silently synthesize board messages into atomic view.json projections (threads, workstreams, attention queue, and milestones). Never post directly to channels.',
          },
          {
            id: 'na1',
            timestamp: t(13),
            role: 'assistant',
            kind: 'handoff',
            title: 'Published atomic view.json snapshot (#13)',
            model: 'gemini-3.1-flash-lite',
            handoffTarget: 'Overview Projection',
            handoffArtifactTitle: 'view.json @ seq #13',
            handoffReportMarkdown:
              '- **Threads:** 3 (SMR Regulatory Scope, Grid & Executive Brief, Multi-Provider Retrieval)\n- **Workstreams:** 5 (3 done, 1 review, 1 active)\n- **Attention Queue:** 1 high-severity geographic scope decision (`cit-5`)',
            text: 'Published atomic view.json at as_of_seq=13 (3 threads, 5 workstreams, 1 high-severity decision).',
          },
        ],
      },
    ],
    board,
    sections,
    evidence,
    citations,
    view,
    prefs: loadDefaultPrefs(),
    monitor: {
      cronActive: true,
      dormant: false,
      intervalSeconds: 180,
      tickCount: 2,
      quietTicks: 0,
      lastTickAt: t(13),
      lastStallSignature: null,
      alertsForCurrentStall: 0,
      ticksSinceLastAlert: 0,
      repingedMembers: [],
    },
    providerPolicy: {
      mode: 'auto',
      enabledProviders: [
        'google_search',
        'context_dev',
        'tinyfish',
        'brave',
        'tavily',
        'exa',
        'firecrawl',
        'openalex',
        'arxiv',
        'pubmed',
        'crossref',
      ],
      fallbackToGoogleSearch: true,
    },
  };

  const { seedMatrix, seedStorm } = buildSeedMatrixAndStorm(evidence);
  session.extractionMatrix = existing?.extractionMatrix ?? seedMatrix;
  session.stormRoundtable = existing?.stormRoundtable ?? seedStorm;
  session.liveActivities =
    existing?.liveActivities && existing.liveActivities.length > 0
      ? existing.liveActivities
      : buildSeedActivities();

  if (existing && existing.report.editedByUser) {

    session.report = existing.report;
    session.title = existing.title;
  }

  saveCouncilSession(session);
  return session;
}
