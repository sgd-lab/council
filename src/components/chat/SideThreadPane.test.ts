import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deriveChildThreadApprovals } from './ChildThreadApprovals';
import { buildTimelineRenderItems, resolveFollowEndAfterScrollEvent } from './MessagesTimeline';
import {
  parseParentDelegationPrompt,
  projectSubagentStreamToTimeline,
} from './SideThreadPane.logic';
import { buildUnifiedSubagentEntries } from './SubagentsPanel.logic';
import type { CouncilMember } from '../../council/types';
import type { RuntimeRequest, ThreadProjection } from '../../stores/orchestrationTypes';

test('projectSubagentStreamToTimeline extracts parent_delegation and all 6 typed work-log items', () => {
  const now = '2026-12-22T10:00:00.000Z';
  const projection: ThreadProjection = {
    thread: {
      id: 'child-1',
      councilId: 'c1',
      title: 'Battery supply chain scout',
      status: 'running',
      parentThreadId: 'root:c1',
      delegated: true,
      role: 'scout',
      wavePhase: 'Scout',
      modelLabel: 'Gemini 4 Hydrogen',
      interactive: true,
      modelSelection: { instanceId: 'byok:gemini', model: 'gemini-4-hydrogen', provider: 'gemini' },
      runtimeMode: 'auto_research',
      interactionMode: 'default',
      worktreePath: null,
      activeProviderThreadId: null,
      activeRunId: 'run-1',
      lastRunOrdinal: 1,
      createdAt: now,
      updatedAt: now,
    },
    runs: [{ id: 'run-1', status: 'running', ordinal: 1 }],
    nodes: [],
    subagents: [],
    messages: [
      {
        id: 'm1',
        threadId: 'child-1',
        runId: 'run-1',
        role: 'assistant',
        text: 'Found 4 primary filings.',
        streaming: false,
        attachments: [],
        createdBy: 'agent',
        creationSource: 'api',
        createdAt: now,
        updatedAt: now,
      },
    ],
    turnItems: [
      {
        id: 'ti-del',
        threadId: 'child-1',
        runId: 'run-1',
        nodeId: null,
        ordinal: 0,
        status: 'completed',
        title: 'Delegated brief',
        type: 'parent_delegation',
        prompt: 'Verify lithium hydroxide contracts for 2025-2027.',
        objective: 'Check Tier-1 filings',
        attachedContext: [{ label: 'IEA Report.pdf', kind: 'pdf_page', pageNumber: 12 }],
        parentThreadId: 'root:c1',
        parentTitle: 'Council Chair',
        startedAt: now,
        completedAt: now,
        updatedAt: now,
      },
      {
        id: 'ti-reason',
        threadId: 'child-1',
        runId: 'run-1',
        nodeId: null,
        ordinal: 1,
        status: 'completed',
        title: 'Thought',
        type: 'reasoning',
        text: 'Cross-checking contract tonnages across SEC filings.',
        streaming: false,
        startedAt: now,
        completedAt: now,
        updatedAt: now,
      },
      {
        id: 'ti-read',
        threadId: 'child-1',
        runId: 'run-1',
        nodeId: null,
        ordinal: 2,
        status: 'completed',
        title: 'Read IEA Report p. 12',
        type: 'resource_read',
        resourceKind: 'pdf_page',
        uri: 'IEA Report.pdf',
        pageNumber: 12,
        snippet: 'Refining capacity grew 32% YoY.',
        startedAt: now,
        completedAt: now,
        updatedAt: now,
      },
      {
        id: 'ti-search',
        threadId: 'child-1',
        runId: 'run-1',
        nodeId: null,
        ordinal: 3,
        status: 'completed',
        title: 'Search lithium filings',
        type: 'search',
        engine: 'academic',
        query: 'lithium hydroxide capacity 2026',
        resultCount: 6,
        sources: [{ title: 'USGS 2026', url: 'https://usgs.gov/li', domain: 'usgs.gov' }],
        startedAt: now,
        completedAt: now,
        updatedAt: now,
      },
      {
        id: 'ti-edit',
        threadId: 'child-1',
        runId: 'run-1',
        nodeId: null,
        ordinal: 4,
        status: 'completed',
        title: 'Updated supply section',
        type: 'draft_write',
        targetPath: 'sections/supply.md',
        diff: '- old line\n+ new line',
        additions: 1,
        deletions: 1,
        startedAt: now,
        completedAt: now,
        updatedAt: now,
      },
      {
        id: 'ti-tool',
        threadId: 'child-1',
        runId: 'run-1',
        nodeId: null,
        ordinal: 5,
        status: 'failed',
        title: 'fetch_sec_filing',
        type: 'tool_call',
        toolName: 'fetch_sec_filing',
        callStatus: 'failed',
        error: 'HTTP 429 rate limit',
        startedAt: now,
        completedAt: now,
        updatedAt: now,
      },
      {
        id: 'ti-qa',
        threadId: 'child-1',
        runId: 'run-1',
        nodeId: null,
        ordinal: 6,
        status: 'waiting',
        title: 'Scope question',
        type: 'question_answer',
        question: 'Include spot market forecasts or contracts only?',
        askedBy: 'child-1',
        decision: 'pending',
        startedAt: now,
        completedAt: null,
        updatedAt: now,
      },
    ],
    plans: [],
  };

  const projected = projectSubagentStreamToTimeline({ projection });
  assert.equal(projected.delegation?.objective, 'Check Tier-1 filings');
  assert.equal(projected.delegation?.prompt, 'Verify lithium hydroxide contracts for 2025-2027.');
  assert.equal(projected.delegation?.contextItems?.[0]?.label, 'IEA Report.pdf');
  assert.equal(projected.messages.length, 1);

  const work = projected.workEntriesByMessageId.m1 ?? [];
  assert.deepEqual(
    work.map((w) => w.itemType),
    ['reasoning', 'resource_read', 'search', 'draft_write', 'tool_call', 'question_answer'],
  );
  assert.equal(work[3]?.diff, '- old line\n+ new line');
  assert.equal(work[4]?.status, 'failed');
  assert.equal(work[5]?.status, 'waiting');

  // Verify buildTimelineRenderItems keeps parent_delegation at index 0 and keeps urgent items in Zen mode.
  const zenItems = buildTimelineRenderItems({
    messages: projected.messages,
    compactions: [],
    explicitDividers: [],
    parentDelegation: projected.delegation,
    workEntriesByMessageId: projected.workEntriesByMessageId,
    workGroupMode: 'zen',
  });
  assert.equal(zenItems[0]?.kind, 'parent_delegation');
  assert.equal(zenItems.some((i) => i.kind === 'work_group'), true);
});

test('deriveChildThreadApprovals surfaces bubbled pending child RuntimeRequests for 1-click jump', () => {
  const req: RuntimeRequest = {
    id: 'r-99',
    threadId: 'root:c1',
    sourceThreadId: 'child-wait',
    sourceThreadTitle: 'Policy auditor',
    bubbledFromChild: true,
    kind: 'approval',
    status: 'pending',
    prompt: 'Approve fetching 12 PDF filings?',
    createdAt: '2026-12-22T10:00:00.000Z',
    updatedAt: '2026-12-22T10:00:00.000Z',
  };
  const entries = buildUnifiedSubagentEntries({ pendingRequests: [req], rootThreadId: 'root:c1' });
  const approvals = deriveChildThreadApprovals(entries, [req]);
  assert.equal(approvals.length, 1);
  assert.equal(approvals[0]?.subagentId, 'child-wait');
  assert.equal(approvals[0]?.title, 'Policy auditor');
  assert.equal(approvals[0]?.prompt, 'Approve fetching 12 PDF filings?');
});

test('resolveFollowEndAfterScrollEvent releases follow immediately on upward user scroll', () => {
  assert.equal(
    resolveFollowEndAfterScrollEvent({ currentlyFollowing: true, isAtEnd: false, userInitiated: true }),
    false,
  );
  // Layout shrink / non-user event while scrolled up must NOT re-arm follow.
  assert.equal(
    resolveFollowEndAfterScrollEvent({ currentlyFollowing: false, isAtEnd: false, userInitiated: false }),
    false,
  );
  // Scrolling all the way back to bottom re-arms follow.
  assert.equal(
    resolveFollowEndAfterScrollEvent({ currentlyFollowing: false, isAtEnd: true, userInitiated: true }),
    true,
  );
});

test('buildTimelineRenderItems places assistant work_group chronologically before the assistant message', () => {
  const items = buildTimelineRenderItems({
    messages: [
      {
        id: 'a1',
        role: 'assistant',
        text: 'Scaling follows a sublinear power law.',
        timestamp: '2026-12-22T10:01:00.000Z',
        status: 'complete',
      },
    ],
    compactions: [],
    explicitDividers: [],
    parentDelegation: {
      prompt: 'Investigate test-time compute scaling.',
      parentTitle: 'Council Chair',
    },
    workEntriesByMessageId: {
      a1: [
        {
          id: 'r1',
          itemType: 'reasoning',
          title: 'Thought',
          reasoningText: 'Comparing verifier overhead across token budgets.',
          status: 'completed',
        },
        {
          id: 's1',
          itemType: 'search',
          title: 'Search scaling laws',
          query: 'test-time compute scaling laws',
          status: 'completed',
        },
      ],
    },
    workGroupMode: 'show-all',
  });

  assert.deepEqual(
    items.map((i) => i.kind),
    ['parent_delegation', 'work_group', 'message'],
  );
});

test('parseParentDelegationPrompt cleanly extracts objective lead, Q1..Qn questions, and planned queries', () => {
  const prompt = [
    'Investigate "Scaling Laws for Test-Time Compute" across 3 iterative rounds.',
    'Research Questions:',
    'Q1: Does accuracy follow a power-law relationship with test-time compute?',
    'Q2: How does context length constraint impact the scaling coefficient?',
    'Planned Web Queries: test-time compute scaling laws; optimal inference token budget',
    'Planned Academic Queries (openalex, arxiv, crossref): inference-time compute scaling; verifier accuracy',
  ].join('\n');

  const parsed = parseParentDelegationPrompt(prompt);
  assert.equal(parsed.hasStructure, true);
  assert.equal(
    parsed.lead,
    'Investigate "Scaling Laws for Test-Time Compute" across 3 iterative rounds.',
  );
  assert.equal(parsed.questions.length, 2);
  assert.equal(parsed.questions[0]?.id, 'Q1');
  assert.equal(parsed.questions[1]?.id, 'Q2');
  assert.equal(parsed.plannedQueries.length, 2);
  assert.deepEqual(parsed.plannedQueries[0]?.items, [
    'test-time compute scaling laws',
    'optimal inference token budget',
  ]);
});

test('projectSubagentStreamToTimeline surfaces live thinking and reading activity for working CouncilMember', () => {
  const member: CouncilMember = {
    name: 'scout-scaling',
    title: 'Scaling Laws Scout',
    chessPiece: 'knight',
    role: 'scout',
    model: 'coarena:gpt-6-1-sol',
    brief: 'Analyze test-time compute tradeoffs.',
    state: 'working',
    currentAction: 'Reading arXiv:2502.11402 p. 4',
    lastThought: 'Checking whether verifier-guided search beats naive majority voting above 32k tokens.',
    channels: ['#research'],
    ownedSections: ['Scaling Laws'],
    workspace: 'section_lock',
    wakeMode: 'any',
    waitSince: 0,
    lastReadSeq: 0,
    lastPostSeq: null,
    lastPostTime: null,
    addedBy: 'coordinator',
    conversation: [],
    turnCount: 0,
    addedAt: '2026-12-22T10:00:00.000Z',
  };

  const projected = projectSubagentStreamToTimeline({ member });
  assert.equal(projected.liveActivity.isLive, true);
  assert.equal(projected.liveActivity.phase, 'reading');
  assert.equal(projected.liveActivity.verb, 'Reading');
  assert.equal(
    projected.liveActivity.activeThought,
    'Checking whether verifier-guided search beats naive majority voting above 32k tokens.',
  );
  assert.equal(
    projected.trailingWorkEntries.some((e) => e.itemType === 'reasoning' && e.streaming),
    true,
  );
  assert.equal(
    projected.trailingWorkEntries.some((e) => e.itemType === 'resource_read' && e.status === 'running'),
    true,
  );
});
