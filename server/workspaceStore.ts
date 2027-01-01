import crypto from 'node:crypto';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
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
import {
  closeChatsDb,
  deleteCouncilSessionFromDb,
  listCouncilSessionSummariesFromDb,
  loadCouncilSessionFromDb,
  saveCouncilSessionToDb,
  setChatsDbWorkspacesRootProvider,
} from './chatsDb';
import {
  renameWithRetryAsync,
  renameWithRetrySync,
  resolveSafeChildPath as resolveSafeChildPathShared,
} from './fsAtomic';
import {
  migrateLegacyWorkspacesOnStartup,
  migrateSingleLegacyWorkspace,
  parseBoardJsonlWithSalvage,
  resetLegacyMigrationCache,
} from './legacySessionMigrator';

const DEFAULT_WORKSPACES_ROOT = path.resolve(process.cwd(), '.council-workspaces');
let customWorkspacesRootForTests: string | null = null;
const lastWrittenHash = new Map<string, string>();
const lastDbSessionHash = new Map<string, string>();
const ensuredDirs = new Set<string>();
let atomicWriteSeq = 0;

setChatsDbWorkspacesRootProvider(() => customWorkspacesRootForTests ?? DEFAULT_WORKSPACES_ROOT);

function computeFastHash(content: string): string {
  return crypto.createHash('sha1').update(content).digest('base64');
}

function clearCachesForPrefix(dirPath: string): void {
  const prefix = dirPath.endsWith(path.sep) ? dirPath : `${dirPath}${path.sep}`;
  for (const key of lastWrittenHash.keys()) {
    if (key === dirPath || key.startsWith(prefix)) {
      lastWrittenHash.delete(key);
    }
  }
  for (const dir of ensuredDirs) {
    if (dir === dirPath || dir.startsWith(prefix)) {
      ensuredDirs.delete(dir);
    }
  }
}

function ensureDirSyncCached(dir: string): void {
  if (ensuredDirs.has(dir)) return;
  fs.mkdirSync(dir, { recursive: true });
  ensuredDirs.add(dir);
}

async function ensureDirAsyncCached(dir: string): Promise<void> {
  if (ensuredDirs.has(dir)) return;
  await fsPromises.mkdir(dir, { recursive: true });
  ensuredDirs.add(dir);
}

export function setWorkspacesRootForTests(dirPath: string | null): void {
  closeChatsDb();
  resetLegacyMigrationCache();
  customWorkspacesRootForTests = dirPath ? path.resolve(dirPath) : null;
  lastWrittenHash.clear();
  lastDbSessionHash.clear();
  ensuredDirs.clear();
}

export function getWorkspacesRoot(): string {
  return customWorkspacesRootForTests ?? DEFAULT_WORKSPACES_ROOT;
}

function getDefaultPrefsPath(): string {
  return path.join(getWorkspacesRoot(), 'default_prefs.md');
}

export function ensureRootDir(): void {
  ensureDirSyncCached(getWorkspacesRoot());
}

export function resolveSafeChildPath(baseDir: string, ...segments: string[]): string {
  return resolveSafeChildPathShared(baseDir, ...segments);
}

export function atomicWriteFile(filePath: string, content: string): void {
  ensureDirSyncCached(path.dirname(filePath));
  atomicWriteSeq = (atomicWriteSeq + 1) % 1_000_000;
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${atomicWriteSeq}.tmp`;
  try {
    fs.writeFileSync(tmpPath, content, 'utf8');
    renameWithRetrySync(tmpPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {}
    throw err;
  }
}

export async function atomicWriteFileAsync(
  filePath: string,
  content: string,
  shouldCommit?: () => boolean,
): Promise<boolean> {
  await ensureDirAsyncCached(path.dirname(filePath));
  atomicWriteSeq = (atomicWriteSeq + 1) % 1_000_000;
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${atomicWriteSeq}.tmp`;
  try {
    await fsPromises.writeFile(tmpPath, content, 'utf8');
    if (shouldCommit && !shouldCommit()) {
      try {
        await fsPromises.unlink(tmpPath);
      } catch {}
      return false;
    }
    await renameWithRetryAsync(tmpPath, filePath);
    return true;
  } catch (err) {
    try {
      await fsPromises.unlink(tmpPath);
    } catch {}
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

function collectSessionWriteEntries(
  session: CouncilSession,
): { sectionsDir: string; entries: Array<{ filePath: string; content: string }> } {
  const dir = getCouncilDir(session.id);
  const sectionsDir = resolveSafeChildPath(dir, 'sections');
  const entries: Array<{ filePath: string; content: string }> = [];

  for (const section of session.sections) {
    const safeSlug = validateSafeSlug(section.slug);
    if (!safeSlug) continue;
    entries.push({
      filePath: resolveSafeChildPath(sectionsDir, `${safeSlug}.md`),
      content: section.content,
    });
  }

  const jsonl = session.board.map((m) => JSON.stringify(m)).join('\n') + (session.board.length ? '\n' : '');
  const prefsBody = session.prefs.map((p) => `- ${p}`).join('\n') + (session.prefs.length ? '\n' : '');
  const cappedActivities = (session.liveActivities ?? []).slice(-80);
  const reportMarkdown = session.report?.markdown ?? '';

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
      wordCount: session.report?.wordCount ?? countMarkdownWords(reportMarkdown),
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
    ...(typeof session.blockTier4Sources === 'boolean'
      ? { blockTier4Sources: session.blockTier4Sources }
      : {}),
    ...(Array.isArray(session.customStormPersonas) && session.customStormPersonas.length > 0
      ? { customStormPersonas: session.customStormPersonas }
      : {}),
  };

  entries.push(
    { filePath: resolveSafeChildPath(dir, 'board.jsonl'), content: jsonl },
    { filePath: resolveSafeChildPath(dir, 'view.json'), content: JSON.stringify(session.view) },
    { filePath: resolveSafeChildPath(dir, 'prefs.md'), content: prefsBody },
    { filePath: resolveSafeChildPath(dir, 'evidence.json'), content: JSON.stringify(session.evidence) },
    { filePath: resolveSafeChildPath(dir, 'citations.json'), content: JSON.stringify(session.citations) },
    { filePath: resolveSafeChildPath(dir, 'chat.json'), content: JSON.stringify(session.chat ?? []) },
    { filePath: resolveSafeChildPath(dir, 'activities.json'), content: JSON.stringify(cappedActivities) },
    { filePath: resolveSafeChildPath(dir, 'report.md'), content: reportMarkdown },
    { filePath: resolveSafeChildPath(dir, 'state.json'), content: JSON.stringify(statePayload) },
  );

  if (session.extractionMatrix) {
    entries.push({
      filePath: resolveSafeChildPath(dir, 'matrix.json'),
      content: JSON.stringify(session.extractionMatrix),
    });
  }
  if (session.stormRoundtable) {
    entries.push({
      filePath: resolveSafeChildPath(dir, 'storm.json'),
      content: JSON.stringify(session.stormRoundtable),
    });
  }
  if (session.prismaScreening) {
    entries.push({
      filePath: resolveSafeChildPath(dir, 'prisma.json'),
      content: JSON.stringify(session.prismaScreening),
    });
  }

  return { sectionsDir, entries };
}

const saveGenerationByCouncil = new Map<string, number>();

function isFlatFileMirrorEnabled(): boolean {
  return process.env.COUNCIL_MIRROR_FLAT_FILES === '1';
}

function bumpSaveGeneration(councilId: string): number {
  const next = (saveGenerationByCouncil.get(councilId) ?? 0) + 1;
  saveGenerationByCouncil.set(councilId, next);
  return next;
}

export function saveCouncilSession(session: CouncilSession): void {
  bumpSaveGeneration(session.id);
  ensureRootDir();

  if (!isFlatFileMirrorEnabled()) {
    const dbHash = computeFastHash(JSON.stringify(session));
    if (lastDbSessionHash.get(session.id) === dbHash) return;
    saveCouncilSessionToDb(session);
    lastDbSessionHash.set(session.id, dbHash);
    return;
  }

  const { sectionsDir, entries } = collectSessionWriteEntries(session);
  ensureDirSyncCached(sectionsDir);

  let anyDirty = false;
  const entryHashes: string[] = [];
  for (const { filePath, content } of entries) {
    const hash = computeFastHash(content);
    entryHashes.push(hash);
    if (lastWrittenHash.get(filePath) === hash) continue;
    anyDirty = true;
    atomicWriteFile(filePath, content);
    lastWrittenHash.set(filePath, hash);
  }

  const dbHash = computeFastHash(entryHashes.join('|'));
  if (anyDirty || lastDbSessionHash.get(session.id) !== dbHash) {
    saveCouncilSessionToDb(session);
    lastDbSessionHash.set(session.id, dbHash);
  }
}

let globalSaveEpoch = 0;

async function saveCouncilSessionAsync(session: CouncilSession, expectedGen: number, expectedEpoch = globalSaveEpoch): Promise<void> {
  const isStillCurrent = () =>
    globalSaveEpoch === expectedEpoch && (saveGenerationByCouncil.get(session.id) ?? 0) === expectedGen;
  if (!isStillCurrent()) return;
  await ensureDirAsyncCached(getWorkspacesRoot());
  if (!isStillCurrent()) return;

  if (!isFlatFileMirrorEnabled()) {
    const dbHash = computeFastHash(JSON.stringify(session));
    if (lastDbSessionHash.get(session.id) === dbHash) return;
    saveCouncilSessionToDb(session);
    if (isStillCurrent()) {
      lastDbSessionHash.set(session.id, dbHash);
    }
    return;
  }

  const { sectionsDir, entries } = collectSessionWriteEntries(session);
  await ensureDirAsyncCached(sectionsDir);
  if (!isStillCurrent()) return;

  const dirty: Array<{ filePath: string; content: string; hash: string }> = [];
  const entryHashes: string[] = [];
  for (const { filePath, content } of entries) {
    const hash = computeFastHash(content);
    entryHashes.push(hash);
    if (lastWrittenHash.get(filePath) === hash) continue;
    dirty.push({ filePath, content, hash });
  }

  const dbHash = computeFastHash(entryHashes.join('|'));
  if (dirty.length === 0 && lastDbSessionHash.get(session.id) === dbHash) return;

  if (dirty.length > 0) {
    await Promise.all(
      dirty.map(async ({ filePath, content, hash }) => {
        const isCurrent = isStillCurrent;
        if (!isCurrent()) return;
        const committed = await atomicWriteFileAsync(filePath, content, isCurrent);
        if (committed && isCurrent()) {
          lastWrittenHash.set(filePath, hash);
        }
      }),
    );
  }

  if (isStillCurrent() && lastDbSessionHash.get(session.id) !== dbHash) {
    saveCouncilSessionToDb(session);
    lastDbSessionHash.set(session.id, dbHash);
  }
}

const pendingSaveTimers = new Map<string, NodeJS.Timeout>();
const pendingSaveSessions = new Map<string, CouncilSession>();
const inFlightAsyncSaves = new Map<string, Promise<void>>();

function dispatchAsyncSave(session: CouncilSession): Promise<void> {
  const expectedGen = saveGenerationByCouncil.get(session.id) ?? 0;
  const prev = inFlightAsyncSaves.get(session.id) ?? Promise.resolve();
  const next = prev
    .catch(() => undefined)
    .then(() => saveCouncilSessionAsync(session, expectedGen))
    .catch((err) => {
      console.error(`Async workspace save failed for ${session.id}:`, err);
    });
  const tracked = next.finally(() => {
    if (inFlightAsyncSaves.get(session.id) === tracked) {
      inFlightAsyncSaves.delete(session.id);
    }
  });
  inFlightAsyncSaves.set(session.id, tracked);
  return tracked;
}

export function scheduleSaveCouncilSession(session: CouncilSession, delayMs = 80): void {
  const existing = pendingSaveTimers.get(session.id);
  if (existing) {
    clearTimeout(existing);
    pendingSaveTimers.delete(session.id);
  }

  pendingSaveSessions.set(session.id, session);
  const effectiveDelay = Math.max(0, Math.floor(delayMs));
  const timer = setTimeout(() => {
    pendingSaveTimers.delete(session.id);
    const latest = pendingSaveSessions.get(session.id);
    pendingSaveSessions.delete(session.id);
    if (latest) {
      void dispatchAsyncSave(latest);
    }
  }, effectiveDelay);
  pendingSaveTimers.set(session.id, timer);
}

export function scheduleCouncilSessionSave(
  session: CouncilSession,
  options?: { immediate?: boolean },
): void {
  const isTerminal =
    options?.immediate ||
    session.orchestrationStage === 'done' ||
    session.orchestrationStage === 'stopped' ||
    session.orchestrationStage === 'error' ||
    session.orchestrationStage === 'idle';

  if (isTerminal) {
    cancelPendingWorkspaceSave(session.id);
    saveCouncilSession(session);
    return;
  }

  scheduleSaveCouncilSession(session, 80);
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

export function cancelAllPendingWorkspaceSaves(): number {
  globalSaveEpoch += 1;
  let cancelled = 0;
  for (const timer of pendingSaveTimers.values()) {
    clearTimeout(timer);
    cancelled += 1;
  }
  pendingSaveTimers.clear();
  if (pendingSaveSessions.size > cancelled) {
    cancelled = pendingSaveSessions.size;
  }
  pendingSaveSessions.clear();
  lastDbSessionHash.clear();
  return cancelled;
}

export async function flushPendingWorkspaceSaves(): Promise<number> {
  for (const timer of pendingSaveTimers.values()) {
    clearTimeout(timer);
  }
  pendingSaveTimers.clear();

  const queued = Array.from(pendingSaveSessions.values());
  pendingSaveSessions.clear();

  const promises: Promise<void>[] = [];
  for (const session of queued) {
    promises.push(dispatchAsyncSave(session));
  }
  for (const inFlight of inFlightAsyncSaves.values()) {
    promises.push(inFlight);
  }
  if (promises.length > 0) {
    await Promise.all(promises);
  }
  return queued.length;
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
  const fromDb = loadCouncilSessionFromDb(councilId);
  if (fromDb) return fromDb;

  let dir: string;
  try {
    dir = getCouncilDir(councilId);
  } catch {
    return null;
  }
  const statePath = resolveSafeChildPath(dir, 'state.json');
  if (!fs.existsSync(statePath)) return null;

  // Attempt non-destructive migration into chats.db first so SQLite remains authoritative.
  const migrated = migrateSingleLegacyWorkspace(getWorkspacesRoot(), councilId);
  if (migrated.migrated) {
    const reloaded = loadCouncilSessionFromDb(migrated.councilId);
    if (reloaded) return reloaded;
  }

  try {
    const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    const readJson = <T>(filename: string, fallback: T): T => {
      const p = resolveSafeChildPath(dir, filename);
      return fs.existsSync(p) ? (JSON.parse(fs.readFileSync(p, 'utf8')) as T) : fallback;
    };

    const boardPath = resolveSafeChildPath(dir, 'board.jsonl');
    const board: BoardMessage[] = fs.existsSync(boardPath)
      ? parseBoardJsonlWithSalvage(fs.readFileSync(boardPath, 'utf8')).messages
      : [];

    const view = JSON.parse(fs.readFileSync(resolveSafeChildPath(dir, 'view.json'), 'utf8')) as NarratorView;
    const evidence = readJson<EvidenceRecord[]>('evidence.json', []);
    const citations = readJson<CitationCheck[]>('citations.json', []);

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

    const chat = readJson<ChatMessage[]>('chat.json', []);
    const liveActivities = readJson<AgentActivityEvent[]>('activities.json', []).slice(-80);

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
    const extractionMatrix = readJson('matrix.json', undefined);
    const stormRoundtable = readJson('storm.json', undefined);
    const prismaScreening = readJson('prisma.json', undefined);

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
      ...(prismaScreening ? { prismaScreening } : {}),
      ...(typeof state.blockTier4Sources === 'boolean'
        ? { blockTier4Sources: state.blockTier4Sources }
        : {}),
      ...(Array.isArray(state.customStormPersonas) && state.customStormPersonas.length > 0
        ? { customStormPersonas: state.customStormPersonas }
        : {}),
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
  migrateLegacyWorkspacesOnStartup(getWorkspacesRoot());
  return listCouncilSessionSummariesFromDb();
}

export function deleteCouncilWorkspace(councilId: string): boolean {
  bumpSaveGeneration(councilId);
  cancelPendingWorkspaceSave(councilId);
  lastDbSessionHash.delete(councilId);
  const dbDeleted = deleteCouncilSessionFromDb(councilId);
  let dirDeleted = false;
  try {
    const dir = getCouncilDir(councilId);
    clearCachesForPrefix(dir);
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
      dirDeleted = true;
    }
  } catch {
    // ignore invalid slug dir lookup if deleted solely from DB
  }
  return dbDeleted || dirDeleted;
}

export function ensureSeedCouncil(): CouncilSession | null {
  ensureRootDir();
  return null;
}
