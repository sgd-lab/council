import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CouncilSession } from '../src/council/types';
import {
  deleteCouncilWorkspace,
  ensureSeedCouncil,
  flushPendingWorkspaceSaves,
  getCouncilDir,
  listCouncilSummaries,
  loadCouncilSession,
  saveCouncilSession,
  scheduleSaveCouncilSession,
  setWorkspacesRootForTests,
} from './workspaceStore';
import {
  allocateNextCitationId,
  allocateNextEvidenceId,
} from './chatsDb';
import {
  closeLibraryDb,
  listLibraryDocuments,
  setLibraryDbPathForTests,
} from './libraryDb';

function makeTestSession(id: string): CouncilSession {
  const now = new Date().toISOString();
  return {
    id,
    title: `Test Council ${id}`,
    researchBrief: 'Evaluate persistence dirty-hash skipping and write-behind batching.',
    status: 'active',
    orchestrationStage: 'researching',
    createdAt: now,
    updatedAt: now,
    defaultModel: 'gemini-4-hydrogen',
    defaultThinkingLevel: 'HIGH',
    researchMode: 'deep',
    boardSeq: 2,
    channels: [
      { name: 'general', topic: 'Main coordination', createdAt: now, createdBy: 'coordinator', archived: false },
    ],
    members: [
      {
        name: 'coordinator',
        chessPiece: 'king',
        role: 'coordinator',
        title: 'Lead Coordinator',
        brief: 'Coordinate council session',
        model: 'gemini-4-hydrogen',
        state: 'waiting',
        channels: ['general'],
        ownedSections: [],
        workspace: 'inherit',
        wakeMode: 'mentions',
        waitSince: 0,
        lastReadSeq: 2,
        lastPostSeq: 2,
        lastPostTime: now,
        addedBy: 'system',
        addedAt: now,
        turnCount: 1,
        conversation: [],
      },
    ],
    board: [
      {
        seq: 1,
        author: 'coordinator',
        channel: 'general',
        text: 'Initial brief',
        timestamp: now,
        mentions: [],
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
        author: 'coordinator',
        channel: 'general',
        text: 'Evidence check',
        timestamp: now,
        mentions: [],
        channelMentions: [],
        isAll: false,
        isDone: false,
        isStall: false,
        isQuota: false,
        isFeedback: false,
        isDefaultFeedback: false,
        refs: [],
      },
    ],
    sections: [
      {
        slug: 'intro',
        title: 'Introduction',
        order: 1,
        owner: 'coordinator',
        status: 'drafting',
        updatedAt: now,
        content: '# Introduction\n\nCompact persistence validation.',
        wordCount: 4,
        evidenceIds: ['ev-1'],
        revision: 1,
      },
    ],
    evidence: Array.from({ length: 12 }, (_, idx) => ({
      id: `ev-${idx + 1}`,
      title: `Paper ${idx + 1}`,
      url: `https://example.org/paper-${idx + 1}`,
      query: 'persistence benchmark',
      provider: 'openalex',
      retrievedBy: 'scout-1',
      retrievedAt: now,
      rawSnippet: 'Representative academic evidence snippet for persistence testing.'.repeat(4),
      extractedFacts: ['Fact A', 'Fact B'],
    })),
    citations: [],
    chat: [],
    liveActivities: [],
    report: {
      title: `Test Council ${id}`,
      markdown: '# Test Report\n\nBody text for persistence verification.',
      updatedAt: now,
      revision: 1,
      wordCount: 8,
      editedByUser: false,
    },
    view: {
      version: 1,
      as_of_seq: 2,
      updated_at: now,
      goal: { title: 'Test goal', line: 'Verify persistence' },
      headline: 'Active investigation',
      running_summary: 'Summary state',
      phase: { label: 'Researching', index: 1, total: 4 },
      threads: [],
      workstreams: [],
      attention: [],
      milestones: [],
      risks: [],
      now: {},
    },
    prefs: ['Prefer peer-reviewed sources'],
    monitor: {
      cronActive: false,
      dormant: true,
      intervalSeconds: 300,
      tickCount: 0,
      quietTicks: 0,
      lastTickAt: now,
      lastStallSignature: null,
      alertsForCurrentStall: 0,
      ticksSinceLastAlert: 0,
      repingedMembers: [],
    },
    providerPolicy: {
      mode: 'auto',
      enabledProviders: ['openalex', 'crossref'],
      fallbackToGoogleSearch: true,
    },
  };
}

function withTempWorkspaceAndLibrary(fn: () => Promise<void> | void) {
  return async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-ws-test-'));
    const workspacesDir = path.join(tmpDir, 'workspaces');
    const dbPath = path.join(tmpDir, 'library.db');
    setWorkspacesRootForTests(workspacesDir);
    setLibraryDbPathForTests(dbPath);
    try {
      await fn();
    } finally {
      await flushPendingWorkspaceSaves();
      closeLibraryDb();
      setLibraryDbPathForTests(null);
      setWorkspacesRootForTests(null);
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  };
}

describe('workspaceStore persistence & performance', () => {
  it(
    'does not auto-seed demo data into fresh production workspace storage',
    withTempWorkspaceAndLibrary(() => {
      const result = ensureSeedCouncil();
      assert.equal(result, null);
      assert.equal(listCouncilSummaries().length, 0);
      assert.equal(loadCouncilSession('ai-grid-2026'), null);
      assert.equal(listLibraryDocuments().length, 0);
    }),
  );

  it(
    'writes compact JSON and skips unchanged files via content-hash dirty tracking when COUNCIL_MIRROR_FLAT_FILES=1',
    withTempWorkspaceAndLibrary(() => {
      const prevMirror = process.env.COUNCIL_MIRROR_FLAT_FILES;
      process.env.COUNCIL_MIRROR_FLAT_FILES = '1';
      try {
        const session = makeTestSession('dirty-skip-bench');
        saveCouncilSession(session);

        const dir = getCouncilDir(session.id);
        const stateRaw = fs.readFileSync(path.join(dir, 'state.json'), 'utf8');
        assert.equal(stateRaw.includes('\n'), false);

        const evidencePath = path.join(dir, 'evidence.json');
        const reportPath = path.join(dir, 'report.md');
        const past = new Date(Date.now() - 60_000);
        fs.utimesSync(evidencePath, past, past);
        fs.utimesSync(reportPath, past, past);
        const prevEvidenceMtime = fs.statSync(evidencePath).mtimeMs;
        const prevReportMtime = fs.statSync(reportPath).mtimeMs;

        session.boardSeq += 1;
        session.board.push({
          seq: session.boardSeq,
          author: 'coordinator',
          channel: 'general',
          text: 'Delta board message',
          timestamp: new Date().toISOString(),
          mentions: [],
          channelMentions: [],
          isAll: false,
          isDone: false,
          isStall: false,
          isQuota: false,
          isFeedback: false,
          isDefaultFeedback: false,
          refs: [],
        });
        session.updatedAt = new Date().toISOString();
        saveCouncilSession(session);

        assert.equal(fs.statSync(evidencePath).mtimeMs, prevEvidenceMtime);
        assert.equal(fs.statSync(reportPath).mtimeMs, prevReportMtime);

        const t0 = performance.now();
        for (let i = 0; i < 50; i += 1) {
          saveCouncilSession(session);
        }
        const elapsedMs = performance.now() - t0;
        assert.ok(elapsedMs < 150, `Expected 50 dirty-skipped saves < 150ms, got ${elapsedMs.toFixed(2)}ms`);

        const reloaded = loadCouncilSession(session.id);
        assert.ok(reloaded);
        assert.equal(reloaded.board.length, 3);
        assert.equal(reloaded.evidence.length, 12);
        assert.equal(deleteCouncilWorkspace(session.id), true);
      } finally {
        if (prevMirror === undefined) {
          delete process.env.COUNCIL_MIRROR_FLAT_FILES;
        } else {
          process.env.COUNCIL_MIRROR_FLAT_FILES = prevMirror;
        }
      }
    }),
  );

  it(
    'defaults to SQLite-only persistence without redundant flat-file mirrors and preserves dirty-column updates',
    withTempWorkspaceAndLibrary(() => {
      const prevMirror = process.env.COUNCIL_MIRROR_FLAT_FILES;
      delete process.env.COUNCIL_MIRROR_FLAT_FILES;
      try {
        const session = makeTestSession('sqlite-default-dirty-cols');
        session.extractionMatrix = {
          generatedAt: session.createdAt,
          model: 'gemini-4-hydrogen',
          columns: [{ id: 'c1', label: 'Effect Size', description: 'Primary outcome' }],
          rows: [
            {
              evidenceId: 'ev-1',
              cells: {
                c1: { value: 'HR 0.72', quote: 'HR 0.72 (p=0.002)', confidence: 'high', humanVerified: false },
              },
            },
          ],
        };
        saveCouncilSession(session);

        const dir = getCouncilDir(session.id);
        assert.equal(fs.existsSync(path.join(dir, 'state.json')), false);
        assert.equal(fs.existsSync(path.join(dir, 'matrix.json')), false);
        assert.equal(fs.existsSync(path.join(dir, 'report.md')), false);

        // 1-field metadata edit skips rewriting unchanged giant columns while persisting the change
        session.title = 'Renamed Council Title';
        session.updatedAt = new Date(Date.now() + 1000).toISOString();
        saveCouncilSession(session);

        // In-place array mutation on sections & citations must still persist cleanly
        session.sections[0].content = '# Introduction\n\nUpdated section body.';
        session.citations.push({
          id: 'cit-1',
          sectionSlug: 'intro',
          claimText: 'Validated claim',
          evidenceId: 'ev-1',
          verdict: 'verified',
          auditor: 'auditor-1',
          auditorNote: 'Matched source',
          checkedAt: new Date().toISOString(),
          confidence: 0.95,
        });
        session.updatedAt = new Date(Date.now() + 2000).toISOString();
        saveCouncilSession(session);

        // Replacing extractionMatrix reference must persist updated matrix
        session.extractionMatrix = {
          ...session.extractionMatrix,
          rows: [
            {
              evidenceId: 'ev-1',
              cells: {
                c1: { value: 'HR 0.68', quote: 'Updated HR 0.68', confidence: 'high', humanVerified: true },
              },
            },
          ],
        };
        session.updatedAt = new Date(Date.now() + 3000).toISOString();
        saveCouncilSession(session);

        const reloaded = loadCouncilSession(session.id);
        assert.ok(reloaded);
        assert.equal(reloaded.title, 'Renamed Council Title');
        assert.equal(reloaded.sections[0].content, '# Introduction\n\nUpdated section body.');
        assert.equal(reloaded.citations.length, 1);
        assert.equal(reloaded.citations[0].verdict, 'verified');
        assert.equal(reloaded.extractionMatrix?.rows[0].cells.c1.value, 'HR 0.68');
        assert.equal(reloaded.extractionMatrix?.rows[0].cells.c1.humanVerified, true);
        assert.equal(reloaded.report.markdown, session.report.markdown);
      } finally {
        if (prevMirror === undefined) {
          delete process.env.COUNCIL_MIRROR_FLAT_FILES;
        } else {
          process.env.COUNCIL_MIRROR_FLAT_FILES = prevMirror;
        }
      }
    }),
  );

  it(
    'preserves strictly monotonic C-19 evidence/citation IDs across save -> allocate -> prune -> save and persists in-place EvidenceRecord restMeta edits',
    withTempWorkspaceAndLibrary(() => {
      const session = makeTestSession('c19-monotonic-and-restmeta');
      session.evidence = session.evidence.slice(0, 2); // ev-1, ev-2
      session.citations = [
        {
          id: 'cit-1',
          sectionSlug: 'intro',
          claimText: 'Initial claim',
          evidenceId: 'ev-1',
          verdict: 'verified',
          auditor: 'auditor-1',
          auditorNote: 'ok',
          checkedAt: session.createdAt,
        },
      ];
      saveCouncilSession(session);

      // Allocate ev-3, ev-4, ev-5 and cit-2, cit-3, cit-4 in SQLite
      assert.equal(allocateNextEvidenceId(session.id), 'ev-3');
      assert.equal(allocateNextEvidenceId(session.id), 'ev-4');
      assert.equal(allocateNextEvidenceId(session.id), 'ev-5');
      assert.equal(allocateNextCitationId(session.id), 'cit-2');
      assert.equal(allocateNextCitationId(session.id), 'cit-3');
      assert.equal(allocateNextCitationId(session.id), 'cit-4');

      // Prune ev-4, ev-5 and cit-3, cit-4; add only ev-3 and cit-2 then save
      session.evidence.push({
        id: 'ev-3',
        title: 'Paper 3',
        url: 'https://example.org/paper-3',
        query: 'monotonicity test',
        provider: 'openalex',
        retrievedBy: 'scout-1',
        retrievedAt: session.updatedAt,
        rawSnippet: 'Snippet 3',
        extractedFacts: ['Fact 3'],
      });
      session.citations.push({
        id: 'cit-2',
        sectionSlug: 'intro',
        claimText: 'Second claim',
        evidenceId: 'ev-3',
        verdict: 'verified',
        auditor: 'auditor-1',
        auditorNote: 'ok',
        checkedAt: session.updatedAt,
      });
      // Also mutate restMeta properties in place on ev-1
      session.evidence[0].pageWordCount = 4321;
      session.evidence[0].identificationSource = 'citation_snowballing_backward';
      session.evidence[0].vaultDocId = 'doc-vault-99';
      session.updatedAt = new Date(Date.now() + 4000).toISOString();
      saveCouncilSession(session);

      // Next allocations MUST continue from 6 and 5 — never regress to 4 / 3
      assert.equal(allocateNextEvidenceId(session.id), 'ev-6');
      assert.equal(allocateNextCitationId(session.id), 'cit-5');

      const reloaded = loadCouncilSession(session.id);
      assert.ok(reloaded);
      const ev1 = reloaded.evidence.find((e) => e.id === 'ev-1');
      assert.ok(ev1);
      assert.equal(ev1.pageWordCount, 4321);
      assert.equal(ev1.identificationSource, 'citation_snowballing_backward');
      assert.equal(ev1.vaultDocId, 'doc-vault-99');
    }),
  );

  it(
    'debounces streaming ticks with scheduleSaveCouncilSession and flushes cleanly',
    withTempWorkspaceAndLibrary(async () => {
      const session = makeTestSession('write-behind-test');

      const scheduleStart = performance.now();
      for (let i = 0; i < 30; i += 1) {
        session.boardSeq = 10 + i;
        session.updatedAt = new Date().toISOString();
        scheduleSaveCouncilSession(session, 40);
      }
      const scheduleElapsedMs = performance.now() - scheduleStart;
      assert.ok(scheduleElapsedMs < 25, `Expected 30 debounced schedules < 25ms, got ${scheduleElapsedMs.toFixed(2)}ms`);

      const flushed = await flushPendingWorkspaceSaves();
      assert.equal(flushed, 1);

      const reloaded = loadCouncilSession(session.id);
      assert.ok(reloaded);
      assert.equal(reloaded.boardSeq, 39);
    }),
  );
});
