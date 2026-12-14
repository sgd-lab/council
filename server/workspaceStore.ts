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

const DEFAULT_WORKSPACES_ROOT = path.resolve(process.cwd(), '.council-workspaces');
let customWorkspacesRootForTests: string | null = null;

export function setWorkspacesRootForTests(dirPath: string | null): void {
  customWorkspacesRootForTests = dirPath ? path.resolve(dirPath) : null;
}

export function getWorkspacesRoot(): string {
  return customWorkspacesRootForTests ?? DEFAULT_WORKSPACES_ROOT;
}

function getDefaultPrefsPath(): string {
  return path.join(getWorkspacesRoot(), 'default_prefs.md');
}

export function ensureRootDir(): void {
  fs.mkdirSync(getWorkspacesRoot(), { recursive: true });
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
  return resolveSafeChildPath(getWorkspacesRoot(), safeId);
}

export function saveDefaultPrefs(prefs: string[]): void {
  ensureRootDir();
  const body = prefs.map((line) => `- ${line}`).join('\n') + (prefs.length ? '\n' : '');
  atomicWriteFile(getDefaultPrefsPath(), body);
}

export function loadDefaultPrefs(): string[] {
  const prefsPath = getDefaultPrefsPath();
  if (!fs.existsSync(prefsPath)) return [];
  return fs
    .readFileSync(prefsPath, 'utf8')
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
      ...(session.report?.truncated ? { truncated: true } : {}),
      ...(session.report?.truncationWarning
        ? { truncationWarning: session.report.truncationWarning }
        : {}),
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

export function cancelPendingWorkspaceSave(councilId: string): boolean {
  let cancelled = false;
  const timer = pendingSaveTimers.get(councilId);
  if (timer) {
    clearTimeout(timer);
    pendingSaveTimers.delete(councilId);
    cancelled = true;
  }
  if (pendingSaveSessions.delete(councilId)) {
    cancelled = true;
  }
  return cancelled;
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
      ...(state.reportMeta?.truncated ? { truncated: true } : {}),
      ...(typeof state.reportMeta?.truncationWarning === 'string' && state.reportMeta.truncationWarning.trim()
        ? { truncationWarning: state.reportMeta.truncationWarning }
        : {}),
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
  const entries = fs.readdirSync(getWorkspacesRoot(), { withFileTypes: true });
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

export function ensureSeedCouncil(): CouncilSession | null {
  ensureRootDir();
  return null;
}
