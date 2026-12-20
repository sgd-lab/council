import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CouncilSession } from '../../src/council/types';
import {
  closeChatsDb,
  createPinnedMemory,
  getAllChatMessagesForBranch,
  getArtifact,
  listCompactionSummaries,
  saveCouncilSessionToDb,
  setChatsDbPathForTests,
  upsertBoardMessage,
  upsertChatMessage,
} from '../chatsDb';
import {
  clearSessionUsageCache,
  recordSessionLlmUsage,
  setCostLedgerRootDirForTests,
  setSessionBudgetCap,
} from '../costLedger';
import {
  runSessionCompaction,
  StructuredCompactionSummarySchema,
  verifyCompactionSummary,
} from './compactionEngine';
import {
  assembleChatContext,
  offloadLargeOutputToArtifact,
} from './contextAssembler';

function createTempEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-p2-compact-'));
  setChatsDbPathForTests(path.join(dir, 'chats.db'));
  setCostLedgerRootDirForTests(dir);
  return {
    dir,
    cleanup() {
      closeChatsDb();
      setChatsDbPathForTests(null);
      setCostLedgerRootDirForTests(null);
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function makeBaseSession(id: string, model = 'gemini-4-hydrogen'): CouncilSession {
  const now = new Date().toISOString();
  return {
    id,
    title: 'Long-Lived Battery Study',
    researchBrief: 'Evaluate solid-state battery energy density and cycle life.',
    status: 'active',
    orchestrationStage: 'idle',
    createdAt: now,
    updatedAt: now,
    defaultModel: model,
    defaultThinkingLevel: 'LOW',
    researchMode: 'deep',
    boardSeq: 0,
    channels: [{ name: 'main', topic: 'Main', createdBy: 'system', createdAt: now, archived: false }],
    members: [],
    board: [],
    sections: [],
    evidence: [],
    citations: [],
    chat: [],
    liveActivities: [],
    report: {
      title: 'Battery Study',
      markdown: '# Battery Study\n\n## Findings\nSolid-state cells show promise [ev-1].',
      updatedAt: now,
      revision: 1,
      wordCount: 8,
      editedByUser: false,
    },
    view: {
      version: 1,
      as_of_seq: 0,
      updated_at: now,
      goal: { title: 'Battery Study', line: '' },
      headline: '',
      running_summary: '',
      phase: { label: 'Source Discovery', index: 1, total: 4 },
      threads: [],
      workstreams: [],
      attention: [],
      milestones: [],
      risks: [],
      now: {},
    },
    prefs: [],
    monitor: {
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
    providerPolicy: { mode: 'auto', enabledProviders: [], fallbackToGoogleSearch: true },
    activeBranchId: 'main',
  };
}

function seedMessages(councilId: string, count: number, textFactory: (seq: number) => string) {
  for (let i = 1; i <= count; i += 1) {
    upsertChatMessage(
      councilId,
      {
        id: `${councilId}-m-${i}`,
        role: i % 2 === 1 ? 'user' : 'assistant',
        text: textFactory(i),
        timestamp: new Date(Date.UTC(2026, 11, 20, 10, i, 0)).toISOString(),
        seq: i,
        status: 'complete',
      },
      { branchId: 'main', seq: i },
    );
  }
}

test('StructuredCompactionSummarySchema rejects invalid summaries and verifyCompactionSummary checks anchors & citations', () => {
  assert.equal(StructuredCompactionSummarySchema.safeParse({ goal: '' }).success, false);
  assert.equal(StructuredCompactionSummarySchema.safeParse({ decisions: [] }).success, false);

  const validSummary = {
    goal: 'Evaluate solid-state battery separators targeting 500 Wh/kg.',
    decisions: [{ text: 'Adopt ceramic-sulfide hybrid focus', seqRefs: [2] }],
    facts: [{ text: 'Cycle life reached 92.5% retention after 1000 cycles', citations: ['ev-7'], seqRefs: [4] }],
    sources: [{ evId: 'ev-7', title: 'Sulfide Cell Paper', keyFinding: '92.5% retention' }],
    open_items: [{ text: 'Check manufacturing yield', seqRefs: [6] }],
    rejected_ideas: [{ text: 'Pure polymer at 25C', reason: 'Low conductivity', seqRefs: [3] }],
    user_prefs: ['Cite primary papers only'],
  };

  const pinned = [
    {
      id: 'pin-1',
      councilId: 'c1',
      kind: 'constraint' as const,
      title: 'Thermal ceiling',
      content: 'Keep operating ceiling below 92.5% degradation threshold [ev-7]',
      tokenEstimate: 20,
      priority: 100,
      pinnedBy: 'user',
      sourceSeqStart: 1,
      sourceSeqEnd: 2,
      sourceMessageId: null,
      active: true,
      version: 1,
      createdAt: '',
      updatedAt: '',
    },
  ];

  // Missing "Thermal" and "ceiling" anchor terms
  const failCheck = verifyCompactionSummary({
    rawCandidate: validSummary,
    rawSourceText: 'Note on Thermal ceiling 92.5% [ev-7] and [art-abc123]',
    rawTokensReplaced: 300,
    providerModel: 'gemini-3.1-flash-lite',
    pinnedItems: pinned,
  });
  assert.equal(failCheck.verification.ok, false);
  assert.ok(failCheck.verification.missingCitationIds.includes('art-abc123'));
  assert.ok(failCheck.verification.missingPinnedAnchors.some((a) => /thermal|ceiling/i.test(a)));

  const passSummary = {
    ...validSummary,
    facts: [
      ...validSummary.facts,
      { text: 'Thermal ceiling constraint tracked with raw table', citations: ['ev-7', 'art-abc123'], seqRefs: [5] },
    ],
  };
  const passCheck = verifyCompactionSummary({
    rawCandidate: passSummary,
    rawSourceText: 'Note on Thermal ceiling 92.5% [ev-7] and [art-abc123]',
    rawTokensReplaced: 300,
    providerModel: 'gemini-3.1-flash-lite',
    pinnedItems: pinned,
  });
  assert.equal(passCheck.verification.ok, true);
});

test('runSessionCompaction retries once on missing citation/anchor and commits retried_verified keeping raw history intact', async () => {
  const env = createTempEnv();
  try {
    const cid = 'cmp-retry-ok';
    saveCouncilSessionToDb(makeBaseSession(cid));
    createPinnedMemory({
      councilId: cid,
      kind: 'constraint',
      title: 'Ceramic separator',
      content: 'Focus exclusively on Ceramic separator architecture.',
      priority: 120,
    });
    seedMessages(cid, 12, (seq) =>
      seq === 3
        ? `Key result citing [ev-42] and [cit-9] on Ceramic separator ${'details '.repeat(35)}`
        : `Turn ${seq} battery discussion ${'context '.repeat(35)}`,
    );

    let calls = 0;
    const result = await runSessionCompaction({
      councilId: cid,
      activeModel: 'gemini-4-hydrogen',
      force: true,
      minVerbatimTailTurns: 4,
      callModel: async (p) => {
        calls += 1;
        if (calls === 1) {
          // Intentionally omit ev-42, cit-9, and pinned anchor on attempt 1
          return {
            text: JSON.stringify({
              goal: 'Study batteries',
              decisions: [],
              facts: [{ text: 'Some fact', citations: [], seqRefs: [1] }],
              sources: [],
              open_items: [],
              rejected_ideas: [],
              user_prefs: [],
            }),
            usedModel: 'gemini-3.1-flash-lite',
            durationMs: 12,
            truncated: false,
            usage: { promptTokens: 400, completionTokens: 60, cachedTokens: 0, totalTokens: 460 },
          };
        }
        // Attempt 2 prompt MUST include the explicit missing IDs list
        assert.match(p.contents, /ev-42/i);
        assert.match(p.contents, /cit-9/i);
        return {
          text: JSON.stringify({
            goal: 'Study Ceramic separator battery architectures',
            decisions: [{ text: 'Use Ceramic separator focus', seqRefs: [3] }],
            facts: [{ text: 'Result verified', citations: ['ev-42', 'cit-9'], seqRefs: [3] }],
            sources: [{ evId: 'ev-42', title: 'Primary Source', keyFinding: 'Ceramic separator data' }],
            open_items: [],
            rejected_ideas: [],
            user_prefs: [],
          }),
          usedModel: 'gemini-3.1-flash-lite',
          durationMs: 14,
          truncated: false,
          usage: { promptTokens: 480, completionTokens: 90, cachedTokens: 0, totalTokens: 570 },
        };
      },
    });

    assert.equal(calls, 2);
    assert.equal(result.compacted, true);
    assert.equal(result.verificationStatus, 'retried_verified');
    assert.equal(result.rawHistoryPreserved, true);
    assert.ok(result.summary);
    assert.ok(result.costUsd > 0);
    assert.ok(result.promptTokens === 880);
    assert.ok(result.completionTokens === 150);

    // Raw chat_messages MUST remain untouched forever
    const rawAfter = getAllChatMessagesForBranch(cid, 'main');
    assert.equal(rawAfter.length, 12);
    const summaries = listCompactionSummaries(cid, { branchId: 'main', scope: 'chat' });
    assert.equal(summaries.length, 1);
    assert.equal(summaries[0].verificationStatus, 'retried_verified');
  } finally {
    env.cleanup();
  }
});

test('runSessionCompaction aborts safely without replacing history on persistent verification failure', async () => {
  const env = createTempEnv();
  try {
    const cid = 'cmp-persistent-fail';
    saveCouncilSessionToDb(makeBaseSession(cid));
    seedMessages(cid, 12, (seq) => `Turn ${seq} mentions critical [ev-99] ${'padding '.repeat(25)}`);

    let calls = 0;
    const res = await runSessionCompaction({
      councilId: cid,
      activeModel: 'gemini-4-hydrogen',
      force: true,
      minVerbatimTailTurns: 4,
      callModel: async () => {
        calls += 1;
        // Always drop ev-99
        return {
          text: JSON.stringify({
            goal: 'Lost citations summary',
            decisions: [],
            facts: [],
            sources: [],
            open_items: [],
            rejected_ideas: [],
            user_prefs: [],
          }),
          usedModel: 'gemini-3.1-flash-lite',
          durationMs: 10,
          truncated: false,
        };
      },
    });

    assert.equal(calls, 2);
    assert.equal(res.compacted, false);
    assert.equal(res.status, 'failed');
    assert.equal(res.verificationStatus, 'failed');
    assert.equal(res.fallbackWindow, true);
    assert.equal(res.rawHistoryPreserved, true);
    assert.ok((res.fallbackWindowMessageCount ?? 0) >= 2);
    assert.equal(listCompactionSummaries(cid, { includeSuperseded: true }).length, 0);
    assert.equal(getAllChatMessagesForBranch(cid, 'main').length, 12);
  } finally {
    env.cleanup();
  }
});

test('hierarchical summary-of-summaries rolls older level-0 summaries into level-1 with child links and superseded=1', async () => {
  const env = createTempEnv();
  try {
    const cid = 'cmp-hierarchical';
    saveCouncilSessionToDb(makeBaseSession(cid));
    const okSummaryCall = async () => ({
      text: JSON.stringify({
        goal: 'Synthesize multi-phase battery investigation',
        decisions: [{ text: 'Proceed with solid-state review', seqRefs: [1] }],
        facts: [{ text: 'All references preserved', citations: ['ev-1', 'ev-2'], seqRefs: [1] }],
        sources: [
          { evId: 'ev-1', title: 'S1', keyFinding: 'Finding 1' },
          { evId: 'ev-2', title: 'S2', keyFinding: 'Finding 2' },
        ],
        open_items: [],
        rejected_ideas: [],
        user_prefs: [],
      }),
      usedModel: 'gemini-3.1-flash-lite',
      durationMs: 8,
      truncated: false,
    });

    // Build 3 leaf batches (10 messages each, min tail 4 -> compacts 6 each time)
    for (let batch = 0; batch < 3; batch += 1) {
      const start = batch * 8 + 1;
      for (let i = 0; i < 8; i += 1) {
        const seq = start + i;
        upsertChatMessage(
          cid,
          {
            id: `h-m-${seq}`,
            role: seq % 2 === 1 ? 'user' : 'assistant',
            text: `Batch ${batch} turn ${seq} referencing [ev-1] and [ev-2]`,
            timestamp: new Date().toISOString(),
            seq,
            status: 'complete',
          },
          { branchId: 'main', seq },
        );
      }
      const res = await runSessionCompaction({
        councilId: cid,
        activeModel: 'gemini-4-hydrogen',
        force: true,
        minVerbatimTailTurns: 2,
        maxActiveSummaries: 2,
        callModel: okSummaryCall,
      });
      assert.equal(res.compacted, true);
    }

    const active = listCompactionSummaries(cid, { branchId: 'main', scope: 'chat', includeSuperseded: false });
    const all = listCompactionSummaries(cid, { branchId: 'main', scope: 'chat', includeSuperseded: true });
    const l1 = active.find((s) => s.level === 1);
    assert.ok(l1, 'expected a level-1 summary-of-summaries');
    assert.ok(l1.childSummaryIds.length >= 2);
    const supersededChildren = all.filter((s) => s.superseded && s.parentSummaryId === l1.id);
    assert.equal(supersededChildren.length, l1.childSummaryIds.length);
    assert.equal(getAllChatMessagesForBranch(cid, 'main').length, 24);
  } finally {
    env.cleanup();
  }
});

test('runSessionCompaction respects BudgetExceededError and leaves raw history intact', async () => {
  const env = createTempEnv();
  try {
    const cid = 'cmp-budget-halt';
    saveCouncilSessionToDb(makeBaseSession(cid));
    seedMessages(cid, 10, (seq) => `Turn ${seq} text`);
    setSessionBudgetCap(cid, 0.01);
    recordSessionLlmUsage({
      councilId: cid,
      provider: 'openai',
      model: 'openai:gpt-4o',
      usage: { promptTokens: 100_000, completionTokens: 10_000, cachedTokens: 0, totalTokens: 110_000 },
    });
    clearSessionUsageCache(cid);

    let llmInvoked = false;
    const res = await runSessionCompaction({
      councilId: cid,
      activeModel: 'gemini-4-hydrogen',
      force: true,
      minVerbatimTailTurns: 4,
      callModel: async () => {
        llmInvoked = true;
        throw new Error('should not call LLM');
      },
    });
    assert.equal(llmInvoked, false);
    assert.equal(res.compacted, false);
    assert.equal(res.status, 'failed');
    assert.equal(res.rawHistoryPreserved, true);
    assert.match(res.warning ?? '', /budget cap/i);
  } finally {
    env.cleanup();
  }
});

test('offloadLargeOutputToArtifact stores >1500 chars and assembleChatContext auto-compacts at 70% & adapts across model switches', async () => {
  const env = createTempEnv();
  try {
    const cid = 'ctx-auto-and-switch';
    const session = makeBaseSession(cid, 'ollama:llama3.2:8b');
    saveCouncilSessionToDb(session);

    const shortRes = offloadLargeOutputToArtifact({
      councilId: cid,
      kind: 'tool_result',
      title: 'Small result',
      content: 'short output',
    });
    assert.equal(shortRes.offloaded, false);
    assert.equal(shortRes.inlineText, 'short output');

    const bigText = `Header data\n${'x'.repeat(2_200)} end marker`;
    const bigRes = offloadLargeOutputToArtifact({
      councilId: cid,
      kind: 'tool_result',
      title: 'Large dump',
      content: bigText,
    });
    assert.equal(bigRes.offloaded, true);
    assert.ok(bigRes.artifactId);
    assert.match(bigRes.inlineText, /\[artifact:art-/);
    assert.equal(getArtifact(cid, bigRes.artifactId!)?.content, bigText);

    // Pinned memory survives compaction AND model switch (1M -> 32k)
    createPinnedMemory({
      councilId: cid,
      kind: 'goal',
      title: 'Electrolyte benchmark',
      content: 'Always track ionic conductivity in mS/cm for Electrolyte benchmark.',
      priority: 150,
    });

    // Seed enough tokens to cross 70% of a 32k ollama window (~28k usable -> ~19.6k trigger)
    seedMessages(cid, 16, (seq) => `Turn ${seq} Electrolyte benchmark [ev-3] ${'detailed experimental report '.repeat(180)}`);

    let compactCalled = false;
    const assembled = await assembleChatContext({
      session,
      prompt: 'What is our latest Electrolyte benchmark takeaway?',
      model: 'ollama:llama3.2:8b',
      systemInstruction: 'You are Council Chair.',
      autoCompact: true,
      callModelForCompaction: async () => {
        compactCalled = true;
        return {
          text: JSON.stringify({
            goal: 'Track Electrolyte benchmark conductivity in mS/cm',
            decisions: [],
            facts: [{ text: 'Conductivity data logged', citations: ['ev-3'], seqRefs: [1] }],
            sources: [{ evId: 'ev-3', title: 'Lab Paper', keyFinding: 'Electrolyte benchmark values' }],
            open_items: [],
            rejected_ideas: [],
            user_prefs: [],
          }),
          usedModel: 'ollama:llama3.2:8b',
          durationMs: 10,
          truncated: false,
        };
      },
    });

    assert.equal(compactCalled, true, 'crossing 70% threshold should trigger auto-compaction');
    assert.equal(assembled.compactionTriggered, true);
    assert.equal(assembled.layers.pinnedCount, 1);
    assert.ok(assembled.layers.summaryCount >= 1);
    assert.ok(assembled.cachedPrefix?.content.includes('Electrolyte benchmark'));
    assert.ok(assembled.messages.length >= 2);

    // Switching from 1M Gemini -> 32k Ollama preserves pinned memory & rolling summaries
    const switchedToSmall = await assembleChatContext({
      session,
      prompt: 'Continue analysis',
      model: 'ollama:qwen2.5:7b',
      systemInstruction: 'You are Council Chair.',
      autoCompact: false,
    });
    assert.equal(switchedToSmall.budget.inputTokenLimit, 32_768);
    assert.equal(switchedToSmall.layers.pinnedCount, 1);
    assert.ok(switchedToSmall.layers.summaryCount >= 1);

    const switchedToLarge = await assembleChatContext({
      session,
      prompt: 'Continue analysis',
      model: 'gemini-4-hydrogen',
      systemInstruction: 'You are Council Chair.',
      autoCompact: false,
    });
    assert.equal(switchedToLarge.budget.inputTokenLimit, 1_000_000);
    assert.equal(switchedToLarge.layers.pinnedCount, 1);
    assert.ok(switchedToLarge.layers.summaryCount >= 1);
  } finally {
    env.cleanup();
  }
});

test('verifyCompactionSummary enforces boundary matching so ev-10 cannot satisfy missing ev-1', () => {
  const checked = verifyCompactionSummary({
    rawCandidate: {
      goal: 'Evaluate solid-state battery performance',
      decisions: [],
      facts: [{ text: 'High-cycle result logged', citations: ['ev-10'], seqRefs: [1] }],
      sources: [{ evId: 'ev-10', title: 'Study 10', keyFinding: 'Long cycle life' }],
      open_items: [],
      rejected_ideas: [],
      user_prefs: [],
    },
    rawSourceText: 'Early claim [ev-1] and later claim [ev-10].',
    rawTokensReplaced: 1200,
    providerModel: 'openai:gpt-4o-mini',
    pinnedItems: [],
    requiredCitationIds: ['ev-1', 'ev-10'],
  });
  assert.equal(checked.verification.ok, false);
  assert.deepEqual(checked.verification.missingCitationIds, ['ev-1']);
});

test('runSessionCompaction commits multi-chunk summaries atomically (zero partial commits on later chunk failure)', async () => {
  const env = createTempEnv();
  try {
    const cid = 'cmp-atomic-chunks';
    saveCouncilSessionToDb(makeBaseSession(cid, 'ollama:llama3.2:latest'));
    // Generate enough raw text to force >= 2 chunks under the 32k summarizer window.
    seedMessages(cid, 30, (seq) => `Turn ${seq} [ev-${seq}] ${'battery impedance spectroscopy measurement data '.repeat(140)}`);

    let calls = 0;
    const res = await runSessionCompaction({
      councilId: cid,
      activeModel: 'ollama:llama3.2:latest',
      summarizerModel: 'ollama:llama3.2:latest',
      force: true,
      skipRollup: true,
      minVerbatimTailTurns: 2,
      callModel: async (params) => {
        calls += 1;
        // Succeed on first chunk, fail verification persistently on chunk 2+.
        const isChunk0 = params.idempotencyKey?.includes('-c0:');
        if (isChunk0) {
          const reqMatch = params.contents.match(/REQUIRED CITATION \/ ARTIFACT IDs[^:\n]*:\s*([^\n]+)/i);
          const ids = reqMatch?.[1] ? reqMatch[1].split(',').map((s) => s.trim()).filter(Boolean) : [];
          return {
            text: JSON.stringify({
              goal: 'Retain battery impedance findings',
              decisions: [],
              facts: [],
              sources: ids.map((evId) => ({ evId, title: 'Ref', keyFinding: 'ok' })),
              open_items: [],
              rejected_ideas: [],
              user_prefs: [],
            }),
            usedModel: 'ollama:llama3.2:latest',
            durationMs: 1,
            truncated: false,
          };
        }
        return { text: '{"broken": true}', usedModel: 'ollama:llama3.2:latest', durationMs: 1, truncated: false };
      },
    });

    assert.ok(calls >= 3, `Expected multi-chunk execution (chunk 0 pass + chunk 1 retry), got ${calls} calls`);
    assert.equal(res.compacted, false);
    assert.equal(res.status, 'failed');
    assert.equal(listCompactionSummaries(cid, { includeSuperseded: true }).length, 0);
  } finally {
    env.cleanup();
  }
});

test('runSessionCompaction(scope=board) paginates past 500 board posts', async () => {
  const env = createTempEnv();
  try {
    const cid = 'cmp-board-paginate';
    saveCouncilSessionToDb(makeBaseSession(cid, 'gemini-4-hydrogen'));
    const now = '2026-12-20T12:00:00.000Z';
    for (let seq = 1; seq <= 560; seq += 1) {
      upsertBoardMessage(cid, {
        seq,
        channel: 'main',
        author: 'scout-1',
        text: seq === 1 ? 'EARLY-BOARD-1 [ev-1] baseline observation.' : `Board update #${seq} nominal.`,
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
      });
    }

    const res = await runSessionCompaction({
      councilId: cid,
      scope: 'board',
      activeModel: 'gemini-4-hydrogen',
      force: true,
      skipRollup: true,
      minVerbatimTailTurns: 6,
      callModel: async (params) => {
        const reqMatch = params.contents.match(/REQUIRED CITATION \/ ARTIFACT IDs[^:\n]*:\s*([^\n]+)/i);
        const ids = reqMatch?.[1] ? reqMatch[1].split(',').map((s) => s.trim()).filter(Boolean) : [];
        return {
          text: JSON.stringify({
            goal: 'Compact all 560 board posts including EARLY-BOARD-1',
            decisions: [],
            facts: [{ text: 'EARLY-BOARD-1 retained', citations: ['ev-1'], seqRefs: [1] }],
            sources: ids.map((evId) => ({ evId, title: 'Board', keyFinding: 'ok' })),
            open_items: [],
            rejected_ideas: [],
            user_prefs: [],
          }),
          usedModel: 'gemini-4-hydrogen',
          durationMs: 1,
          truncated: false,
        };
      },
    });
    assert.equal(res.compacted, true);
    assert.equal(res.summary?.startSeq, 1, 'Board compaction must start at seq 1 even with >500 posts');
    assert.ok((res.summary?.endSeq ?? 0) >= 550);
  } finally {
    env.cleanup();
  }
});
