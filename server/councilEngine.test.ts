import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  callWithBoundedContinuation,
  continueChatResearch,
  createCouncilSession,
  extractCitedEvidenceIds,
  getCouncilUsage,
  parseAndEnsureResearchPlan,
  polishAndVerifyReportMarkdown,
  removeCouncilSession,
  renameCouncilSession,
  resolveCatalogModel,
  runAdversarialCitationAudit,
  sanitizeSessionOutputs,
  splitReportIntoAuditChunks,
  stopChatResearch,
  updateCouncilBudgetCap,
  updateReportMarkdown,
  type ChatMessageWithRoutingMeta,
} from './councilEngine';
import { getCouncilDir, scheduleCouncilSessionSave } from './workspaceStore';
import { buildAgentSystemPrompt } from './councilPrompts';
import { getPoliteUserAgent } from './academicSearch';
import type { EvidenceRecord } from '../src/council/types';

const AUTONOMOUS_FREIGHT_PROMPT =
  'Analyze 2026 autonomous freight trucking and warehouse robotics deployment: regulatory approvals, unit economics per mile, sensor stack trade-offs, and labor market effects.and only use deepseek flash model for all sub agents';

test('parseAndEnsureResearchPlan never returns 0 tracks even when model omits branches array', () => {
  const emptyBranchesJson = JSON.stringify({
    reportTitle: 'Autonomous Freight Trucking and Warehouse Robotics Deployment (2026)',
    mainThesis: 'Commercial scaling in 2026 hinges on corridor approvals and per-mile unit economics.',
    thinkingSummary: 'Decomposed across regulatory, economic, sensor, and labor vectors.',
    branches: [],
  });

  const plan = parseAndEnsureResearchPlan(emptyBranchesJson, AUTONOMOUS_FREIGHT_PROMPT, 4, 2);
  assert.equal(plan.reportTitle, 'Autonomous Freight Trucking and Warehouse Robotics Deployment (2026)');
  assert.equal(plan.branches.length, 4);
  assert.ok(plan.branches.some((b) => /regulatory/i.test(b.topic)));
  assert.ok(plan.branches.some((b) => /unit economics/i.test(b.topic)));
  assert.ok(plan.branches.some((b) => /sensor stack/i.test(b.topic)));
  assert.ok(plan.branches.some((b) => /labor market/i.test(b.topic)));
  for (const b of plan.branches) {
    assert.ok((b.researchQuestions?.length ?? 0) >= 2);
    assert.ok(b.searchQueries.length >= 2);
    assert.ok(!b.searchQueries.some((q) => /deepseek/i.test(q)));
  }
});

test('parseAndEnsureResearchPlan parses aliased tracks key wrapped in markdown fences', () => {
  const aliasedRaw = [
    '```json',
    JSON.stringify({
      title: '2026 Autonomous Freight Outlook',
      thesis: 'Hub-to-hub highways reach cost parity before urban routes.',
      tracks: [
        {
          title: 'FMCSA & State Regulatory Approvals',
          questions: ['Which states permit driverless Class 8 operations in 2026?'],
          queries: ['FMCSA autonomous trucking 2026 approvals'],
        },
        {
          title: 'Unit Economics Per Mile',
          questions: ['What is the 2026 cost per mile for autonomous vs human Class 8 trucks?'],
          queries: ['autonomous freight cost per mile 2026'],
        },
      ],
    }),
    '```',
  ].join('\n');

  const plan = parseAndEnsureResearchPlan(aliasedRaw, AUTONOMOUS_FREIGHT_PROMPT, 4, 2);
  assert.equal(plan.branches.length, 2);
  assert.equal(plan.branches[0].topic, 'FMCSA & State Regulatory Approvals');
  assert.equal(plan.branches[1].topic, 'Unit Economics Per Mile');
});

test('parseAndEnsureResearchPlan falls back cleanly on malformed non-JSON text', () => {
  const plan = parseAndEnsureResearchPlan('Sorry, I cannot output JSON right now.', 'Solid-state battery manufacturing readiness 2026', 3, 2);
  assert.equal(plan.branches.length, 3);
  for (const b of plan.branches) {
    assert.ok(b.slug.length > 0);
    assert.ok(b.searchQueries.length >= 2);
  }
});

test('runAdversarialCitationAudit NEVER rubber-stamps verified on LLM error or malformed JSON', async () => {
  const session = createCouncilSession({
    title: 'Epistemic Honesty Audit Test',
    researchBrief: 'Verify citation auditor never fakes verified verdicts.',
    autoRun: false,
  });

  try {
    const ev1: EvidenceRecord = {
      id: 'ev-1',
      provider: 'brave',
      query: 'test',
      url: 'https://example.org/paper-1',
      title: 'Paper 1',
      rawSnippet: 'Electrochemical reduction over copper-bismuth membranes lowers overpotential under ambient conditions.',
      extractedFacts: [],
      retrievedBy: 'scout-1',
      retrievedAt: new Date().toISOString(),
    };
    session.evidence = [ev1];
    const reportMarkdown = '# Report\n\n## 01. Findings\nCopper-bismuth electrochemical reduction membranes accelerate industrial decarbonization pathways [ev-1] while unindexed [ev-99] was cited.';

    const ctrl = new AbortController();
    const onError = await runAdversarialCitationAudit({
      session,
      reportMarkdown,
      auditorName: 'auditor-chief',
      signal: ctrl.signal,
      callModel: async () => {
        throw new Error('Upstream 503 overloaded');
      },
    });
    const c1 = onError.checks.find((c) => c.evidenceId === 'ev-1');
    const c99 = onError.checks.find((c) => c.evidenceId === 'ev-99');
    assert.equal(c1?.verdict, 'unaudited');
    assert.match(c1?.auditorNote ?? '', /Audit call failed/i);
    assert.equal(c99?.verdict, 'unsupported');
    assert.equal(onError.checks.some((c) => c.verdict === 'verified'), false);

    const onBadJson = await runAdversarialCitationAudit({
      session,
      reportMarkdown,
      auditorName: 'auditor-chief',
      signal: ctrl.signal,
      callModel: async () => ({
        text: 'not valid json {{{',
        usedModel: 'mock-model',
        durationMs: 5,
        truncated: false,
      }),
    });
    assert.equal(onBadJson.checks.find((c) => c.evidenceId === 'ev-1')?.verdict, 'unaudited');
    assert.equal(onBadJson.checks.some((c) => c.verdict === 'verified'), false);
  } finally {
    removeCouncilSession(session.id);
  }
});

test('runAdversarialCitationAudit chunks across entire report beyond 9,000 chars and 16 IDs', async () => {
  const session = createCouncilSession({
    title: 'Full Report Chunked Audit Test',
    researchBrief: 'Verify all sections past 9000 chars and 16 IDs are audited.',
    autoRun: false,
  });

  try {
    session.evidence = Array.from({ length: 20 }, (_, idx) => ({
      id: `ev-${idx + 1}`,
      provider: 'openalex',
      query: 'test',
      url: `https://example.org/p-${idx + 1}`,
      title: `Study ${idx + 1}`,
      rawSnippet: 'Electrochemical reduction over copper-bismuth membranes lowers overpotential under ambient conditions.',
      extractedFacts: [],
      retrievedBy: 'scout-1',
      retrievedAt: new Date().toISOString(),
    }));

    const filler = 'Detailed quantitative methodology and sensitivity analysis across laboratory cohorts. '.repeat(35);
    const makeClaims = (start: number, end: number) =>
      Array.from(
        { length: end - start + 1 },
        (_, i) => `Copper-bismuth electrochemical reduction membranes accelerate industrial decarbonization pathways [ev-${start + i}].`,
      ).join(' ');
    const sectionsMd = [
      '# Long Monograph',
      `## 01. Early Evidence\n${filler}\n${makeClaims(1, 10)}`,
      `## 02. Middle Evidence\n${filler}\n${filler}\n${makeClaims(11, 15)}`,
      `## 03. Late Evidence Past 9000 Chars\n${filler}\n${makeClaims(16, 20)}`,
    ].join('\n\n');

    assert.ok(sectionsMd.length > 10_000, 'Test fixture report must exceed 9,000 chars');
    const chunks = splitReportIntoAuditChunks(sectionsMd);
    assert.ok(chunks.length >= 3, 'Report should be split into multiple section audit chunks');

    let calls = 0;
    const result = await runAdversarialCitationAudit({
      session,
      reportMarkdown: sectionsMd,
      auditorName: 'auditor-chief',
      signal: new AbortController().signal,
      callModel: async (p) => {
        calls += 1;
        const claimLines = p.contents
          .split('\n')
          .map((line) => line.match(/^(\d+):\s*\[(ev-\d+)\]/))
          .filter((m): m is RegExpMatchArray => Boolean(m));
        return {
          text: JSON.stringify({
            results: claimLines.map((m) => ({
              claimIndex: Number(m[1]),
              verdict: m[2] === 'ev-20' ? 'contradicted' : 'verified',
              auditorNote: m[2] === 'ev-20' ? 'Source reports opposite sign.' : 'Matched verbatim.',
            })),
          }),
          usedModel: 'mock-auditor',
          durationMs: 10,
          truncated: false,
        };
      },
    });

    assert.ok(calls >= 2, 'Should invoke unified auditor across multiple batches');
    const ev20 = result.checks.find((c) => c.evidenceId === 'ev-20');
    assert.equal(ev20?.verdict, 'contradicted', 'Citation #20 past 9,000 chars MUST be genuinely audited');
    assert.equal(new Set(result.checks.map((c) => c.evidenceId)).size, 20);
  } finally {
    removeCouncilSession(session.id);
  }
});

test('callWithBoundedContinuation stitches truncated MAX_TOKENS turns up to cap of 2 and flags remaining truncation', async () => {
  let turn = 0;
  const completed = await callWithBoundedContinuation(
    {
      model: 'gemini-4-hydrogen',
      thinkingLevel: 'LOW',
      systemInstruction: 'Write report.',
      contents: 'Draft.',
    },
    {
      maxContinuations: 2,
      callModel: async () => {
        turn += 1;
        if (turn === 1) {
          return {
            text: '# Title\n\nSection 1 discusses battery chemistry for Quantum',
            usedModel: 'gemini-4-hydrogen',
            durationMs: 10,
            finishReason: 'MAX_TOKENS',
            truncated: true,
          };
        }
        return {
          text: 'Scape solid-state separators and finishes cleanly.',
          usedModel: 'gemini-4-hydrogen',
          durationMs: 10,
          finishReason: 'STOP',
          truncated: false,
        };
      },
    },
  );
  assert.equal(completed.continuationsUsed, 1);
  assert.equal(completed.truncated, false);
  assert.equal(
    completed.text,
    '# Title\n\nSection 1 discusses battery chemistry for QuantumScape solid-state separators and finishes cleanly.',
  );

  // When still truncated after 2 continuations, stops cleanly and leaves truncated=true
  let infiniteTurns = 0;
  const stillTruncated = await callWithBoundedContinuation(
    {
      model: 'gemini-4-hydrogen',
      thinkingLevel: 'LOW',
      systemInstruction: 'Write report.',
      contents: 'Draft.',
    },
    {
      maxContinuations: 2,
      callModel: async () => {
        infiniteTurns += 1;
        return {
          text: ` part-${infiniteTurns}`,
          usedModel: 'gemini-4-hydrogen',
          durationMs: 5,
          finishReason: 'MAX_TOKENS',
          truncated: true,
        };
      },
    },
  );
  assert.equal(infiniteTurns, 3, '1 initial turn + 2 bounded continuations');
  assert.equal(stillTruncated.continuationsUsed, 2);
  assert.equal(stillTruncated.truncated, true);
});

test('removeCouncilSession cancels pending deferred workspace saves so deleted workspaces never resurrect', async () => {
  const session = createCouncilSession({
    title: 'Delete Race Regression Test',
    researchBrief: 'Ensure deferred save timers never recreate deleted directories.',
    autoRun: false,
  });
  const dir = getCouncilDir(session.id);

  // Schedule a deferred (non-terminal) workspace save (450ms timer)
  session.orchestrationStage = 'researching';
  scheduleCouncilSessionSave(session);

  // Immediately delete session before deferred timer fires
  const removed = removeCouncilSession(session.id);
  assert.equal(removed, true);
  assert.equal(fs.existsSync(dir), false);

  // Wait past the 450ms deferred timer window
  await new Promise((resolve) => setTimeout(resolve, 600));
  assert.equal(fs.existsSync(dir), false, 'Deleted workspace directory must not resurrect');
});

test('prompts use dynamic UTC date and academicSearch UA respects COUNCIL_CONTACT_EMAIL', () => {
  const session = createCouncilSession({
    title: 'Date Check Test',
    researchBrief: 'Check dynamic UTC date.',
    autoRun: false,
  });
  const prevEmail = process.env.COUNCIL_CONTACT_EMAIL;
  try {
    const coord = session.members.find((m) => m.name === 'coordinator')!;
    const sysPrompt = buildAgentSystemPrompt(coord, session);
    const todayIso = new Date().toISOString().slice(0, 10);
    assert.ok(sysPrompt.includes(todayIso), `System prompt should include dynamic UTC date ${todayIso}`);

    delete process.env.COUNCIL_CONTACT_EMAIL;
    assert.equal(getPoliteUserAgent(), 'CouncilDeepResearch/3.0');
    assert.equal(getPoliteUserAgent().includes('council.local'), false);

    process.env.COUNCIL_CONTACT_EMAIL = 'lab@university.edu';
    assert.equal(getPoliteUserAgent(), 'CouncilDeepResearch/3.0 (mailto:lab@university.edu)');
  } finally {
    if (prevEmail === undefined) delete process.env.COUNCIL_CONTACT_EMAIL;
    else process.env.COUNCIL_CONTACT_EMAIL = prevEmail;
    removeCouncilSession(session.id);
  }
});

test('extractCitedEvidenceIds unpacks grouped [ev-1, ev-2] citations and polishAndVerifyReportMarkdown prunes invalid grouped IDs', () => {
  const md =
    'Single [ev-1], grouped [ev-2, ev-3], semicolon [ev-4; ev-5, ev-2], mixed case [EV-6, ev-1].';
  assert.deepEqual(extractCitedEvidenceIds(md), [
    'ev-1',
    'ev-2',
    'ev-3',
    'ev-4',
    'ev-5',
    'ev-6',
  ]);

  const raw = '# Title\n\nFindings supported by [ev-1, ev-99, ev-2] and [ev-88, ev-99].';
  const polished = polishAndVerifyReportMarkdown(raw, 5);
  assert.equal(polished.includes('[ev-1, ev-2]'), true);
  assert.equal(polished.includes('ev-99'), false);
  assert.equal(polished.includes('ev-88'), false);
});

test('runAdversarialCitationAudit audits every ID unpacked from grouped [ev-1, ev-2] brackets', async () => {
  const session = createCouncilSession({
    title: 'Grouped Citation Audit Test',
    researchBrief: 'Verify grouped citations are unpacked and audited.',
    autoRun: false,
  });
  try {
    session.evidence = [1, 2, 3].map((n) => ({
      id: `ev-${n}`,
      provider: 'openalex',
      query: 'test',
      url: `https://example.org/p-${n}`,
      title: `Paper ${n}`,
      rawSnippet: `Evidence ${n} quantitative finding.`,
      extractedFacts: [],
      retrievedBy: 'scout-1',
      retrievedAt: new Date().toISOString(),
    }));
    const md = '# Report\n\n## 01. Synthesis\nCombined results match across labs [ev-1, ev-2; ev-3].';
    const result = await runAdversarialCitationAudit({
      session,
      reportMarkdown: md,
      auditorName: 'auditor-chief',
      signal: new AbortController().signal,
      callModel: async () => ({
        text: JSON.stringify({
          results: [0, 1, 2].map((idx) => ({
            claimIndex: idx,
            verdict: 'verified',
            auditorNote: 'Verified.',
          })),
        }),
        usedModel: 'mock-model',
        durationMs: 5,
        truncated: false,
      }),
    });
    assert.deepEqual(
      result.checks.map((c) => c.evidenceId).sort(),
      ['ev-1', 'ev-2', 'ev-3'],
    );
  } finally {
    removeCouncilSession(session.id);
  }
});

test('renameCouncilSession and updateCouncilBudgetCap persist updates cleanly', () => {
  const session = createCouncilSession({
    title: 'Original Research Title',
    researchBrief: 'Verify rename and budget cap endpoints.',
    autoRun: false,
  });
  try {
    const renamed = renameCouncilSession(session.id, '  Renamed Publication Monograph  ');
    assert.ok(renamed);
    assert.equal(renamed.summary.title, 'Renamed Publication Monograph');
    assert.equal(session.title, 'Renamed Publication Monograph');
    assert.equal(session.view.goal.title, 'Renamed Publication Monograph');

    const capped = updateCouncilBudgetCap(session.id, 1.25);
    assert.ok(capped);
    assert.equal(capped.budgetCapUsd, 1.25);
    assert.equal(session.budgetCapUsd, 1.25);

    const usage = getCouncilUsage(session.id);
    assert.equal(usage?.budgetCapUsd, 1.25);
  } finally {
    removeCouncilSession(session.id);
  }
});

async function waitForAssistantStage(
  session: { chat: ChatMessageWithRoutingMeta[] },
  assistantMsgId: string,
  timeoutMs = 1500,
): Promise<ChatMessageWithRoutingMeta | undefined> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const msg = session.chat.find((m) => m.id === assistantMsgId);
    if (msg && (msg.stage === 'done' || msg.stage === 'error' || msg.stage === 'stopped')) {
      return msg;
    }
    await new Promise((r) => setTimeout(r, 20));
  }
  return session.chat.find((m) => m.id === assistantMsgId);
}

test('continueChatResearch routes casual question to chat_qa with 0 sub-agents and untouched report', async () => {
  const session = createCouncilSession({
    title: 'Grid Storage Report',
    researchBrief: 'Grid storage economics 2026',
    autoRun: false,
    skipPresetWorkers: true,
  });
  const baseReport = [
    '# Grid Storage Report',
    '',
    '## 01. LFP Economics',
    'Utility-scale LFP battery packs reached $115/kWh installed in 2026 [ev-1].',
    '',
    '## 02. Long-Duration Storage',
    'Iron-air storage targets 100-hour multi-day resilience [ev-2].',
  ].join('\n');
  session.report = {
    title: 'Grid Storage Report',
    markdown: baseReport,
    updatedAt: new Date().toISOString(),
    revision: 1,
    wordCount: 25,
    editedByUser: false,
  };

  try {
    const memberCountBefore = session.members.length;
    continueChatResearch(session, {
      prompt: 'By the way, what was the LFP installed cost per kWh?',
      depsOverride: {
        broadcastSession: () => {},
        callModel: async () => ({
          text: 'The report notes utility-scale LFP packs reached $115/kWh installed in 2026 [ev-1].',
          usedModel: 'mock-model',
          durationMs: 8,
          truncated: false,
        }),
      },
    });
    const lastMsg = session.chat[session.chat.length - 1] as ChatMessageWithRoutingMeta;
    const finished = await waitForAssistantStage(session, lastMsg.id);
    assert.equal(finished?.stage, 'done');
    assert.equal(finished?.routingMeta?.intent, 'chat_qa');
    assert.equal(finished?.routingMeta?.subAgentsUsed, 0);
    assert.equal(finished?.routingMeta?.updatedReport, false);
    assert.equal(session.report.markdown, baseReport);
    assert.equal(session.report.revision, 1);
    assert.equal(session.members.length, memberCountBefore);
  } finally {
    removeCouncilSession(session.id);
  }
});

test('continueChatResearch routes diagram/image edit to report_edit and preserves untouched sections', async () => {
  const session = createCouncilSession({
    title: 'Grid Storage Report',
    researchBrief: 'Grid storage economics 2026',
    autoRun: false,
    skipPresetWorkers: true,
  });
  const baseReport = [
    '# Grid Storage Report',
    '',
    '## 01. LFP Economics',
    'Utility-scale LFP battery packs reached $115/kWh installed in 2026 [ev-1].',
    '',
    '## 02. Long-Duration Storage',
    'Iron-air storage targets 100-hour multi-day resilience [ev-2].',
  ].join('\n');
  session.report = {
    title: 'Grid Storage Report',
    markdown: baseReport,
    updatedAt: new Date().toISOString(),
    revision: 1,
    wordCount: 25,
    editedByUser: false,
  };

  try {
    continueChatResearch(session, {
      prompt: 'Add a chart comparing LFP vs iron-air cost in section 2',
      depsOverride: {
        broadcastSession: () => {},
        saveRevisionSnapshot: () => ({
          id: 'rev-1',
          councilId: session.id,
          revision: 2,
          markdown: session.report.markdown,
          wordCount: 30,
          label: 'edit',
          author: 'coordinator',
          createdAt: new Date().toISOString(),
        }),
        callModel: async () => ({
          text: `\`\`\`council-visual\n${JSON.stringify({
            kind: 'echarts',
            title: 'Storage Cost Comparison',
            option: {
              xAxis: { type: 'category', data: ['LFP', 'Iron-Air'] },
              yAxis: { type: 'value' },
              series: [{ type: 'bar', data: [115, 20] }],
            },
          })}\n\`\`\``,
          usedModel: 'mock-model',
          durationMs: 11,
          truncated: false,
        }),
      },
    });
    const lastMsg = session.chat[session.chat.length - 1] as ChatMessageWithRoutingMeta;
    const finished = await waitForAssistantStage(session, lastMsg.id);
    assert.equal(finished?.stage, 'done');
    assert.equal(finished?.routingMeta?.intent, 'report_edit');
    assert.equal(finished?.routingMeta?.updatedReport, true);
    assert.equal(finished?.routingMeta?.subAgentsUsed, 0);
    assert.ok(session.report.markdown.includes('```council-visual'));
    assert.ok(session.report.markdown.includes('Utility-scale LFP battery packs reached $115/kWh'));
    assert.equal(session.report.revision, 2);
  } finally {
    removeCouncilSession(session.id);
  }
});

test('continueChatResearch routes targeted topic append and explicit multi-topic N-agent prompts accurately', async () => {
  const session = createCouncilSession({
    title: 'Grid Storage Report',
    researchBrief: 'Grid storage economics 2026',
    autoRun: false,
    skipPresetWorkers: true,
  });
  const baseReport = [
    '# Grid Storage Report',
    '',
    '## 01. LFP Economics',
    'Utility-scale LFP battery packs reached $115/kWh installed in 2026 [ev-1].',
    '',
    '## 02. Long-Duration Storage',
    'Iron-air storage targets 100-hour multi-day resilience [ev-2].',
  ].join('\n');
  session.report = {
    title: 'Grid Storage Report',
    markdown: baseReport,
    updatedAt: new Date().toISOString(),
    revision: 1,
    wordCount: 25,
    editedByUser: false,
  };

  try {
    continueChatResearch(session, {
      prompt: 'Research pumped hydro storage siting and add it to the report',
      depsOverride: {
        broadcastSession: () => {},
        saveRevisionSnapshot: () => ({
          id: 'rev-2',
          councilId: session.id,
          revision: 2,
          markdown: session.report.markdown,
          wordCount: 40,
          label: 'append',
          author: 'coordinator',
          createdAt: new Date().toISOString(),
        }),
        runScoutSearch: async ({ agent }) => [
          {
            title: `Pumped Hydro Note ${agent.index}`,
            url: `https://example.org/hydro-${agent.index}`,
            snippet: 'Closed-loop pumped hydro delivers 80% round-trip efficiency.',
            provider: 'brave',
          },
        ],
        callModel: async () => ({
          text: '## 03. Pumped Hydro Storage Siting\nClosed-loop pumped hydro delivers 80% round-trip efficiency [ev-1].',
          usedModel: 'mock-model',
          durationMs: 14,
          truncated: false,
        }),
      },
    });
    const appendMsg = session.chat[session.chat.length - 1] as ChatMessageWithRoutingMeta;
    const finishedAppend = await waitForAssistantStage(session, appendMsg.id);
    assert.equal(finishedAppend?.stage, 'done');
    assert.equal(finishedAppend?.routingMeta?.intent, 'targeted_research_append');
    assert.equal(finishedAppend?.routingMeta?.updatedReport, true);
    assert.ok((finishedAppend?.routingMeta?.subAgentsUsed ?? 0) >= 3);
    assert.ok(session.report.markdown.includes('## 01. LFP Economics'));
    assert.ok(session.report.markdown.includes('## 03. Pumped Hydro Storage Siting'));

    continueChatResearch(session, {
      prompt:
        'Spawn 20 sub-agents to write an exhaustive multi-topic report from scratch covering: 1. Grid; 2. Nuclear; 3. Storage; 4. Cooling.',
    });
    const fullMsg = session.chat[session.chat.length - 1] as ChatMessageWithRoutingMeta;
    assert.equal(fullMsg.routingMeta?.intent, 'full_deep_research');
    stopChatResearch(session);
  } finally {
    removeCouncilSession(session.id);
  }
});

test('resolveCatalogModel honors subq:subq-savant-latest and upgrades non-chat subq:subq-snap-1.3', () => {
  assert.equal(resolveCatalogModel('subq:subq-savant-latest', 'gemini-3-flash-preview'), 'subq:subq-savant-latest');
  assert.equal(resolveCatalogModel('subq:subq-snap-1.3', 'gemini-3-flash-preview'), 'subq:subq-savant-latest');
  assert.equal(resolveCatalogModel(undefined, 'subq:subq-snap-1.3'), 'subq:subq-savant-latest');
});

test('sanitizeSessionOutputs and updateReportMarkdown strip tool-call leaks and normalize unfenced visuals before persisting', () => {
  const session = createCouncilSession({
    title: 'Anti-Leak Sanitization Test',
    researchBrief: 'Verify server-side sanitization strips tool calls and normalizes visuals.',
    model: 'subq:subq-savant-latest',
    autoRun: false,
    skipPresetWorkers: true,
  });

  try {
    assert.equal(session.defaultModel, 'subq:subq-savant-latest');
    session.chat.push({
      id: 'msg-leak-test',
      role: 'assistant',
      text: '<think>hidden</think>\n<tool_call>{"tool":"research_search","arguments":{"q":"battery"}}</tool_call>\nClean answer for user.',
      timestamp: new Date().toISOString(),
      stage: 'done',
    });

    updateReportMarkdown(
      session,
      [
        '# Clean Report',
        '',
        '<tool_call>{"tool":"write_section","arguments":{}}</tool_call>',
        'council-visual {"kind":"echarts","title":"Cost","option":{"xAxis":{"type":"category","data":["2026"]},"yAxis":{"type":"value"},"series":[{"type":"bar","data":[99]}]}}',
      ].join('\n'),
    );
    sanitizeSessionOutputs(session);

    const assistantMsg = session.chat.find((m) => m.id === 'msg-leak-test');
    assert.equal(assistantMsg?.text, 'Clean answer for user.');
    assert.equal(session.report.markdown.includes('<tool_call>'), false);
    assert.ok(session.report.markdown.includes('```council-visual\n'));
  } finally {
    removeCouncilSession(session.id);
  }
});


