import fs from 'node:fs';
import path from 'node:path';
import type {
  AgentActivityEvent,
  BoardMessage,
  ChatMessage,
  CitationCheck,
  CouncilSession,
  EvidenceRecord,
  FinalReportDocument,
  ManuscriptSection,
  NarratorView,
} from '../src/council/types';
import { countMarkdownWords, normalizeThinkingLevel, validateSafeSlug } from '../src/council/protocol';
import {
  createPinnedMemory,
  extractMaxCitationNumberFromSession,
  extractMaxEvidenceNumberFromSession,
  getChatsDb,
  hasCouncilSessionInDb,
  runInTransaction,
  saveCouncilSessionToDb,
  storeArtifact,
} from './chatsDb';
import { atomicWriteFileSyncWithRetry, resolveSafeChildPath } from './fsAtomic';

export interface CorruptBoardLineInfo {
  lineNumber: number;
  error: string;
  rawSnippet: string;
}

export interface LegacyMigrationResult {
  councilId: string;
  migrated: boolean;
  skippedReason?: 'already_migrated' | 'missing_state' | 'invalid_id' | 'failed';
  boardLinesSalvaged: number;
  corruptBoardLines: number;
  diagnosticArtifactId?: string;
  error?: string;
}

export function parseBoardJsonlWithSalvage(rawContent: string): {
  messages: BoardMessage[];
  corruptLines: CorruptBoardLineInfo[];
} {
  const messages: BoardMessage[] = [];
  const corruptLines: CorruptBoardLineInfo[] = [];
  const lines = rawContent.split(/\r?\n/);
  const seenSeq = new Set<number>();

  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as Partial<BoardMessage>;
      if (!parsed || typeof parsed !== 'object') {
        throw new Error('Parsed line is not an object');
      }
      if (typeof parsed.seq !== 'number' || !Number.isFinite(parsed.seq)) {
        throw new Error('Board message missing numeric seq');
      }
      if (seenSeq.has(parsed.seq)) {
        continue;
      }
      seenSeq.add(parsed.seq);
      messages.push({
        seq: parsed.seq,
        channel: typeof parsed.channel === 'string' && parsed.channel ? parsed.channel : 'main',
        author: typeof parsed.author === 'string' && parsed.author ? parsed.author : 'system',
        text: typeof parsed.text === 'string' ? parsed.text : '',
        timestamp: typeof parsed.timestamp === 'string' && parsed.timestamp ? parsed.timestamp : new Date().toISOString(),
        mentions: Array.isArray(parsed.mentions) ? parsed.mentions : [],
        channelMentions: Array.isArray(parsed.channelMentions) ? parsed.channelMentions : [],
        isAll: Boolean(parsed.isAll),
        isDone: Boolean(parsed.isDone),
        isStall: Boolean(parsed.isStall),
        isQuota: Boolean(parsed.isQuota),
        isFeedback: Boolean(parsed.isFeedback),
        isDefaultFeedback: Boolean(parsed.isDefaultFeedback),
        ...(parsed.feedbackBody !== undefined ? { feedbackBody: parsed.feedbackBody } : {}),
        refs: Array.isArray(parsed.refs) ? parsed.refs : [],
      });
    } catch (err) {
      corruptLines.push({
        lineNumber: i + 1,
        error: err instanceof Error ? err.message : String(err),
        rawSnippet: trimmed.slice(0, 500),
      });
    }
  }

  return { messages, corruptLines };
}

function readJsonFileSafe<T>(filePath: string, fallback: T): T {
  if (!fs.existsSync(filePath)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
  } catch {
    return fallback;
  }
}

export function migrateSingleLegacyWorkspace(
  workspacesRoot: string,
  councilId: string,
): LegacyMigrationResult {
  const safeId = validateSafeSlug(councilId);
  if (!safeId || safeId.startsWith('.')) {
    return {
      councilId,
      migrated: false,
      skippedReason: 'invalid_id',
      boardLinesSalvaged: 0,
      corruptBoardLines: 0,
    };
  }

  if (hasCouncilSessionInDb(safeId)) {
    return {
      councilId: safeId,
      migrated: false,
      skippedReason: 'already_migrated',
      boardLinesSalvaged: 0,
      corruptBoardLines: 0,
    };
  }

  let dir: string;
  try {
    dir = resolveSafeChildPath(workspacesRoot, safeId);
  } catch (err) {
    return {
      councilId: safeId,
      migrated: false,
      skippedReason: 'invalid_id',
      boardLinesSalvaged: 0,
      corruptBoardLines: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }

  const statePath = resolveSafeChildPath(dir, 'state.json');
  if (!fs.existsSync(statePath)) {
    return {
      councilId: safeId,
      migrated: false,
      skippedReason: 'missing_state',
      boardLinesSalvaged: 0,
      corruptBoardLines: 0,
    };
  }

  try {
    const state = JSON.parse(fs.readFileSync(statePath, 'utf8')) as Record<string, any>;
    const boardPath = resolveSafeChildPath(dir, 'board.jsonl');
    const boardParsed = fs.existsSync(boardPath)
      ? parseBoardJsonlWithSalvage(fs.readFileSync(boardPath, 'utf8'))
      : { messages: [] as BoardMessage[], corruptLines: [] as CorruptBoardLineInfo[] };

    const view = readJsonFileSafe<NarratorView>(resolveSafeChildPath(dir, 'view.json'), {
      version: 1,
      as_of_seq: Number(state.boardSeq ?? 0),
      updated_at: String(state.updatedAt ?? new Date().toISOString()),
      goal: { title: String(state.title ?? safeId), line: '' },
      headline: '',
      running_summary: '',
      phase: { label: 'Source Discovery', index: 1, total: 4 },
      threads: [],
      workstreams: [],
      attention: [],
      milestones: [],
      risks: [],
      now: {},
    });

    const evidence = readJsonFileSafe<EvidenceRecord[]>(resolveSafeChildPath(dir, 'evidence.json'), []);
    const citations = readJsonFileSafe<CitationCheck[]>(resolveSafeChildPath(dir, 'citations.json'), []);

    const prefsPath = resolveSafeChildPath(dir, 'prefs.md');
    const prefs: string[] = fs.existsSync(prefsPath)
      ? fs
          .readFileSync(prefsPath, 'utf8')
          .split(/\r?\n/)
          .map((l) => l.replace(/^-\s*/, '').trim())
          .filter(Boolean)
      : [];

    const sectionsDir = resolveSafeChildPath(dir, 'sections');
    const sections: ManuscriptSection[] = Array.isArray(state.sectionsMeta)
      ? state.sectionsMeta.map((meta: Omit<ManuscriptSection, 'content'>) => {
          const safeSlug = validateSafeSlug(meta.slug) ?? 'untitled';
          const secPath = resolveSafeChildPath(sectionsDir, `${safeSlug}.md`);
          const content = fs.existsSync(secPath) ? fs.readFileSync(secPath, 'utf8') : '';
          return { ...meta, content };
        })
      : [];

    const chat = readJsonFileSafe<ChatMessage[]>(resolveSafeChildPath(dir, 'chat.json'), []);
    const liveActivities = readJsonFileSafe<AgentActivityEvent[]>(
      resolveSafeChildPath(dir, 'activities.json'),
      [],
    ).slice(-80);

    const reportPath = resolveSafeChildPath(dir, 'report.md');
    let reportMarkdown = fs.existsSync(reportPath) ? fs.readFileSync(reportPath, 'utf8') : '';
    if (!reportMarkdown && sections.length > 0) {
      const ordered = [...sections].sort((a, b) => a.order - b.order);
      reportMarkdown = `# ${state.title ?? safeId}\n\n${ordered.map((s) => s.content.trim()).join('\n\n')}\n`;
    }
    const createdAt = String(state.createdAt ?? new Date().toISOString());
    const updatedAt = String(state.updatedAt ?? createdAt);
    const report: FinalReportDocument = {
      title: String(state.reportMeta?.title ?? state.title ?? safeId),
      markdown: reportMarkdown,
      updatedAt: String(state.reportMeta?.updatedAt ?? updatedAt),
      revision: Number(state.reportMeta?.revision ?? 1),
      wordCount: countMarkdownWords(reportMarkdown),
      editedByUser: Boolean(state.reportMeta?.editedByUser),
      ...(state.reportMeta?.truncated ? { truncated: true } : {}),
      ...(typeof state.reportMeta?.truncationWarning === 'string' && state.reportMeta.truncationWarning.trim()
        ? { truncationWarning: state.reportMeta.truncationWarning }
        : {}),
    };

    const usageData = readJsonFileSafe<{ budgetCapUsd?: number | null }>(
      resolveSafeChildPath(dir, 'usage.json'),
      {},
    );
    const budgetCapUsd =
      typeof usageData?.budgetCapUsd === 'number' && Number.isFinite(usageData.budgetCapUsd)
        ? usageData.budgetCapUsd
        : undefined;

    const defaultModel = String(state.defaultModel || 'gemini-4-hydrogen');
    const extractionMatrix = readJsonFileSafe(resolveSafeChildPath(dir, 'matrix.json'), undefined);
    const stormRoundtable = readJsonFileSafe(resolveSafeChildPath(dir, 'storm.json'), undefined);
    const prismaScreening = readJsonFileSafe(resolveSafeChildPath(dir, 'prisma.json'), undefined);

    const sessionId = String(state.id || safeId);
    const maxBoardSeq = boardParsed.messages.reduce((m, b) => Math.max(m, b.seq), Number(state.boardSeq ?? 0));
    const session: CouncilSession = {
      id: sessionId,
      title: String(state.title ?? safeId),
      researchBrief: String(state.researchBrief ?? ''),
      status: state.status === 'stalled' || state.status === 'done' ? state.status : 'active',
      orchestrationStage: state.orchestrationStage ?? (reportMarkdown ? 'done' : 'idle'),
      createdAt,
      updatedAt,
      defaultModel,
      defaultThinkingLevel: normalizeThinkingLevel(defaultModel, state.defaultThinkingLevel),
      researchMode: state.researchMode === 'fast' ? 'fast' : 'deep',
      boardSeq: maxBoardSeq,
      channels: Array.isArray(state.channels) ? state.channels : [],
      members: Array.isArray(state.members) ? state.members : [],
      board: boardParsed.messages,
      sections,
      evidence,
      citations,
      chat,
      liveActivities,
      report,
      extractionMatrix,
      stormRoundtable,
      ...(prismaScreening ? { prismaScreening } : {}),
      ...(typeof state.blockTier4Sources === 'boolean' ? { blockTier4Sources: state.blockTier4Sources } : {}),
      ...(Array.isArray(state.customStormPersonas) && state.customStormPersonas.length > 0
        ? { customStormPersonas: state.customStormPersonas }
        : {}),
      view,
      prefs,
      monitor: state.monitor ?? {
        cronActive: false,
        dormant: true,
        intervalSeconds: 180,
        tickCount: 0,
        quietTicks: 0,
        lastTickAt: null,
        lastStallSignature: null,
        alertsForCurrentStall: 0,
        ticksSinceLastAlert: 0,
        repingedMembers: [],
      },
      providerPolicy: state.providerPolicy ?? {
        mode: 'auto',
        enabledProviders: [],
        fallbackToGoogleSearch: true,
      },
      ...(state.modelPolicy ? { modelPolicy: state.modelPolicy } : {}),
      ...(typeof state.lastFailedPrompt === 'string' && state.lastFailedPrompt.trim()
        ? { lastFailedPrompt: state.lastFailedPrompt }
        : {}),
      ...(budgetCapUsd !== undefined ? { budgetCapUsd } : {}),
      activeBranchId: 'main',
    };

    let diagnosticArtifactId: string | undefined;

    runInTransaction((db) => {
      saveCouncilSessionToDb(session, { legacyMigratedFrom: dir, db });

      // Ensure monotonic counters strictly surpass max existing IDs in legacy JSON/report.
      const nextEvFloor = extractMaxEvidenceNumberFromSession(session) + 1;
      const nextCitFloor = extractMaxCitationNumberFromSession(session) + 1;
      db.prepare(
        `UPDATE chat_sessions
         SET next_evidence_num = MAX(next_evidence_num, ?),
             next_citation_num = MAX(next_citation_num, ?)
         WHERE id = ?`,
      ).run(nextEvFloor, nextCitFloor, session.id);

      // Seed pinned memory from researchBrief & prefs.md (only if none exists yet).
      if (session.researchBrief.trim()) {
        createPinnedMemory({
          councilId: session.id,
          kind: 'goal',
          title: 'Initial Research Brief',
          content: session.researchBrief.trim(),
          priority: 200,
          pinnedBy: 'system',
          db,
        });
      }
      for (const pref of prefs) {
        if (!pref.trim()) continue;
        createPinnedMemory({
          councilId: session.id,
          kind: 'pref',
          title: 'Workspace Preference',
          content: pref.trim(),
          priority: 120,
          pinnedBy: 'user',
          db,
        });
      }

      if (boardParsed.corruptLines.length > 0) {
        const artifact = storeArtifact({
          councilId: session.id,
          kind: 'diagnostic',
          title: `Legacy migration notice: ${boardParsed.corruptLines.length} corrupt board.jsonl line(s) skipped`,
          mimeType: 'application/json',
          content: JSON.stringify(
            {
              sourceFile: boardPath,
              migratedAt: new Date().toISOString(),
              salvagedCount: boardParsed.messages.length,
              skippedCount: boardParsed.corruptLines.length,
              skippedLines: boardParsed.corruptLines,
            },
            null,
            2,
          ),
          createdBy: 'migration',
          db,
        });
        diagnosticArtifactId = artifact.id;
      }
    });

    // Write a non-destructive marker file while leaving all legacy JSON/JSONL untouched.
    try {
      const markerPath = resolveSafeChildPath(dir, '.legacy-migrated.bak');
      if (!fs.existsSync(markerPath)) {
        atomicWriteFileSyncWithRetry(
          markerPath,
          JSON.stringify(
            {
              councilId: session.id,
              migratedAt: new Date().toISOString(),
              boardLinesSalvaged: boardParsed.messages.length,
              corruptBoardLines: boardParsed.corruptLines.length,
              diagnosticArtifactId: diagnosticArtifactId ?? null,
            },
            null,
            2,
          ),
        );
      }
    } catch {
      // marker is informational only; DB migration already committed atomically
    }

    return {
      councilId: session.id,
      migrated: true,
      boardLinesSalvaged: boardParsed.messages.length,
      corruptBoardLines: boardParsed.corruptLines.length,
      diagnosticArtifactId,
    };
  } catch (err) {
    console.error(`Legacy flat-file migration failed for ${safeId}:`, err);
    return {
      councilId: safeId,
      migrated: false,
      skippedReason: 'failed',
      boardLinesSalvaged: 0,
      corruptBoardLines: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

const migratedWorkspaceRoots = new Set<string>();

export function resetLegacyMigrationCache(workspacesRoot?: string): void {
  if (workspacesRoot) {
    migratedWorkspaceRoots.delete(path.resolve(workspacesRoot));
  } else {
    migratedWorkspaceRoots.clear();
  }
}

export function migrateLegacyWorkspacesOnStartup(
  workspacesRoot: string,
  options?: { force?: boolean },
): LegacyMigrationResult[] {
  const rootKey = path.resolve(workspacesRoot);
  if (!options?.force && migratedWorkspaceRoots.has(rootKey)) return [];
  if (!fs.existsSync(workspacesRoot)) {
    migratedWorkspaceRoots.add(rootKey);
    return [];
  }
  // Ensure chats.db is opened and migrated before scanning.
  const db = getChatsDb();

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(workspacesRoot, { withFileTypes: true });
  } catch {
    return [];
  }

  // Batch-load all existing session IDs once to avoid N x fs.existsSync + N x SQLite queries.
  const existingSessionIds = new Set<string>();
  const existingRows = db.prepare('SELECT id FROM chat_sessions').all() as Array<{ id: string }>;
  for (const row of existingRows) {
    if (typeof row.id === 'string' && row.id) {
      existingSessionIds.add(row.id);
    }
  }

  const results: LegacyMigrationResult[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name.startsWith('.')) continue;
    if (existingSessionIds.has(entry.name)) continue;
    const statePath = path.join(workspacesRoot, entry.name, 'state.json');
    if (!fs.existsSync(statePath)) continue;
    const migration = migrateSingleLegacyWorkspace(workspacesRoot, entry.name);
    if (migration.migrated) {
      existingSessionIds.add(migration.councilId);
    }
    results.push(migration);
  }
  migratedWorkspaceRoots.add(rootKey);
  return results;
}
