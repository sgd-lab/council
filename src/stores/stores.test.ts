import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applyThreadStreamBatch,
  buildSubagentTree,
  emptyReducedThreadStreamState,
  flattenSubagentTree,
} from './threadStreamReducer';
import type {
  AppThread,
  ThreadProjection,
  ThreadStreamItem,
} from './orchestrationTypes';
import {
  MAX_RETAINED_UNSUBSCRIBED_THREADS,
  useOrchestrationStreamStore,
  type WebSocketLike,
} from './orchestrationStreamStore';
import { useThreadStore } from './threadStore';
import { useUiLayoutStore } from './uiLayoutStore';
import { useThemeStore } from './themeStore';
import { useComposerStore } from './composerStore';
import { useResearchPanelsStore } from './researchPanelsStore';

function makeThread(id: string, parentThreadId: string | null = null, status: AppThread['status'] = 'running'): AppThread {
  const now = '2026-12-22T10:00:00.000Z';
  return {
    id,
    councilId: 'c1',
    title: `Thread ${id}`,
    status,
    parentThreadId,
    delegated: parentThreadId !== null,
    role: parentThreadId ? 'scout' : 'coordinator',
    modelSelection: { instanceId: 'byok:openai', model: 'gpt-5', provider: 'openai' },
    runtimeMode: 'read_only',
    interactionMode: 'default',
    worktreePath: null,
    activeProviderThreadId: null,
    activeRunId: status === 'running' ? `run-${id}` : null,
    lastRunOrdinal: 1,
    createdAt: now,
    updatedAt: now,
  };
}

function makeSnapshot(sequence: number, initialText = 'Hello'): ThreadStreamItem {
  const now = '2026-12-22T10:00:00.000Z';
  const projection: ThreadProjection = {
    thread: makeThread('t1', null, 'running'),
    runs: [{ id: 'r1', status: 'running', ordinal: 1 }],
    nodes: [],
    subagents: [],
    messages: [
      {
        id: 'm1',
        threadId: 't1',
        runId: 'r1',
        role: 'assistant',
        text: initialText,
        streaming: true,
        attachments: [],
        createdBy: 'agent',
        creationSource: 'api',
        createdAt: now,
        updatedAt: now,
      },
    ],
    turnItems: [
      {
        id: 'ti1',
        threadId: 't1',
        runId: 'r1',
        nodeId: null,
        ordinal: 1,
        status: 'running',
        title: 'Assistant',
        type: 'assistant_message',
        messageId: 'm1',
        text: initialText,
        streaming: true,
        startedAt: now,
        completedAt: null,
        updatedAt: now,
      },
    ],
    plans: [],
  };
  return {
    kind: 'snapshot',
    snapshotSequence: sequence,
    projection,
    historyCursor: null,
    hasMoreHistory: false,
    latestLocalTurnOrdinal: 1,
  };
}

test('threadStreamReducer applies snapshot, text-delta with mirrorItemId fusion, done, and synchronized', () => {
  const s0 = emptyReducedThreadStreamState();
  const s1 = applyThreadStreamBatch(s0, [
    makeSnapshot(10, 'Hello'),
    {
      kind: 'text-delta',
      sequence: 11,
      target: 'message',
      id: 'm1',
      mirrorItemId: 'ti1',
      offset: 5,
      chunk: ', Council',
      occurredAt: '2026-12-22T10:00:01.000Z',
    },
    {
      kind: 'text-delta',
      sequence: 12,
      target: 'message',
      id: 'm1',
      mirrorItemId: 'ti1',
      offset: 14,
      chunk: '!',
      occurredAt: '2026-12-22T10:00:02.000Z',
      done: true,
    },
    { kind: 'synchronized' },
  ]);

  assert.equal(s1.lastSequence, 12);
  assert.equal(s1.synchronized, true);
  assert.equal(s1.needsSnapshot, false);
  assert.equal(s1.textDeltasApplied, 2);
  assert.equal(s1.projection?.messages[0]?.text, 'Hello, Council!');
  assert.equal(s1.projection?.messages[0]?.streaming, false);
  const ti = s1.projection?.turnItems[0];
  assert.equal(ti?.type, 'assistant_message');
  if (ti?.type === 'assistant_message') {
    assert.equal(ti.text, 'Hello, Council!');
    assert.equal(ti.streaming, false);
    assert.equal(ti.status, 'completed');
  }
});

test('threadStreamReducer ignores stale frames and flags gap on offset jump', () => {
  const s1 = applyThreadStreamBatch(emptyReducedThreadStreamState(), [makeSnapshot(10, 'Hi')]);
  const stale = applyThreadStreamBatch(s1, [
    {
      kind: 'text-delta',
      sequence: 9,
      target: 'message',
      id: 'm1',
      offset: 2,
      chunk: ' stale',
      occurredAt: '2026-12-22T10:00:01.000Z',
    },
  ]);
  assert.equal(stale.projection?.messages[0]?.text, 'Hi');

  const gapped = applyThreadStreamBatch(s1, [
    {
      kind: 'text-delta',
      sequence: 15,
      target: 'message',
      id: 'm1',
      offset: 99,
      chunk: 'bad',
      occurredAt: '2026-12-22T10:00:02.000Z',
    },
  ]);
  assert.equal(gapped.needsSnapshot, true);
});

test('buildSubagentTree and flattenSubagentTree handle 150 nested child subagents in O(N)', () => {
  const threads: AppThread[] = [makeThread('root', null, 'running')];
  for (let i = 1; i <= 10; i += 1) {
    threads.push(makeThread(`l1-${i}`, 'root', i % 3 === 0 ? 'completed' : 'running'));
    for (let j = 1; j <= 14; j += 1) {
      threads.push(
        makeThread(
          `l2-${i}-${j}`,
          `l1-${i}`,
          j % 5 === 0 ? 'failed' : j % 4 === 0 ? 'completed' : 'starting',
        ),
      );
    }
  }
  const tree = buildSubagentTree(threads);
  assert.equal(tree.length, 1);
  assert.equal(tree[0]?.totalDescendants, 150);

  const expanded = new Set<string>(['root', 'l1-1']);
  const rowsCollapsed = flattenSubagentTree(tree, expanded, true);
  // root + 10 level-1 + 14 level-2 under l1-1
  assert.equal(rowsCollapsed.length, 25);

  const allExpanded = new Set(threads.map((t) => t.id));
  const rowsAll = flattenSubagentTree(tree, allExpanded, true);
  assert.equal(rowsAll.length, 151);
});

test('orchestrationStreamStore reconnects with afterSequence resume over WS', async () => {
  useOrchestrationStreamStore.getState().reset();
  const sockets: FakeSocket[] = [];
  class FakeSocket implements WebSocketLike {
    readyState = 0;
    sent: string[] = [];
    onopen: ((ev: Event) => void) | null = null;
    onclose: ((ev: CloseEvent) => void) | null = null;
    onerror: ((ev: Event) => void) | null = null;
    onmessage: ((ev: MessageEvent) => void) | null = null;
    send(data: string) {
      this.sent.push(data);
    }
    close() {
      this.readyState = 3;
    }
  }

  useOrchestrationStreamStore.getState().connect({
    url: 'ws://127.0.0.1:9999/ws/orchestration',
    wsFactory: () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    },
  });

  const sock1 = sockets[0]!;
  sock1.readyState = 1;
  sock1.onopen?.(new Event('open'));
  assert.equal(useOrchestrationStreamStore.getState().status, 'connected');

  const subPromise = useOrchestrationStreamStore.getState().subscribeThread('t1');
  const firstSub = JSON.parse(sock1.sent[0]!);
  assert.equal(firstSub.method, 'subscribeThread');
  assert.equal(firstSub.params.threadId, 't1');
  assert.equal(firstSub.params.afterSequence, undefined);

  sock1.onmessage?.({
    data: JSON.stringify({ id: firstSub.id, ok: true, result: { subscriptionId: 'sub:t1', threadId: 't1' } }),
  } as MessageEvent);
  await subPromise;

  sock1.onmessage?.({
    data: JSON.stringify({
      type: 'thread.stream',
      threadId: 't1',
      items: [makeSnapshot(42, 'Saved')],
    }),
  } as MessageEvent);
  assert.equal(useOrchestrationStreamStore.getState().streamsByThread.t1?.lastSequence, 42);

  // Trigger unexpected close -> reconnect after 500ms -> should resume with afterSequence: 42
  sock1.onclose?.({} as CloseEvent);
  assert.equal(useOrchestrationStreamStore.getState().status, 'reconnecting');

  await new Promise((r) => setTimeout(r, 620));
  assert.ok(sockets.length >= 2, 'should have created reconnect socket');
  const sock2 = sockets[1]!;
  sock2.readyState = 1;
  sock2.onopen?.(new Event('open'));
  const resumeReq = JSON.parse(sock2.sent[0]!);
  assert.equal(resumeReq.method, 'subscribeThread');
  assert.equal(resumeReq.params.afterSequence, 42);

  useOrchestrationStreamStore.getState().reset();
});

test('modular Zustand stores isolate updates and record mid-thread model switch dividers', () => {
  useThreadStore.getState().clearModelSwitchDividers();
  useThreadStore.getState().recordModelSwitchDivider({
    councilId: 'c-test',
    fromModel: 'gemini-4-hydrogen',
    toModel: 'gpt-5.2',
    afterMessageId: 'msg-2',
    afterMessageCount: 2,
  });
  const dividers = useThreadStore.getState().modelSwitchDividers;
  assert.equal(dividers.length, 1);
  assert.equal(dividers[0]?.fromModel, 'gemini-4-hydrogen');
  assert.equal(dividers[0]?.toModel, 'gpt-5.2');

  useUiLayoutStore.getState().setWorkGroupFilterMode('zen');
  assert.equal(useUiLayoutStore.getState().workGroupFilterMode, 'zen');
  useUiLayoutStore.getState().setRightPanelTab('storm');
  assert.equal(useUiLayoutStore.getState().rightPanelTab, 'storm');
  assert.equal(useUiLayoutStore.getState().studioOpen, true);
  assert.equal(useUiLayoutStore.getState().studioPanelMode, 'document');

  const att = useComposerStore.getState().addPasteAttachmentFromText('x'.repeat(40_000));
  assert.equal(att.byteLength, 40_000);
  assert.equal(useComposerStore.getState().pasteAttachments.length, 1);
  useComposerStore.getState().clearPasteAttachments();

  useThemeStore.getState().setTheme('sepia');
  assert.equal(useThemeStore.getState().theme, 'sepia');
  useThemeStore.getState().setTheme('light');

  useResearchPanelsStore.getState().setInspectedEvidenceId('E7');
  assert.equal(useResearchPanelsStore.getState().inspectedEvidenceId, 'E7');
});

test('applyThreadStreamBatch coalesces 2,000 text-deltas & message upserts immutably', () => {
  const now = '2026-12-22T10:00:00.000Z';
  const baseSnap = makeSnapshot(10, 'Start');
  const s0 = applyThreadStreamBatch(emptyReducedThreadStreamState(), [baseSnap]);
  const origMsgText = s0.projection?.messages[0]?.text;

  // Apply 500 message.updated events + 500 sequential text-deltas in one batch
  const items: ThreadStreamItem[] = [];
  let seq = 11;
  for (let i = 2; i <= 500; i += 1) {
    items.push({
      kind: 'event',
      sequence: seq++,
      event: {
        type: 'message.updated',
        threadId: 't1',
        occurredAt: now,
        payload: {
          id: `m${i}`,
          threadId: 't1',
          runId: 'r1',
          role: 'assistant',
          text: `Msg ${i}`,
          streaming: i === 500,
          attachments: [],
          createdBy: 'agent',
          creationSource: 'api',
          createdAt: now,
          updatedAt: now,
        },
      },
    });
  }
  let offset = 'Msg 500'.length;
  for (let i = 0; i < 500; i += 1) {
    const chunk = `-${i}`;
    items.push({
      kind: 'text-delta',
      sequence: seq++,
      target: 'message',
      id: 'm500',
      offset,
      chunk,
      occurredAt: now,
      ...(i === 499 ? { done: true as const } : {}),
    });
    offset += chunk.length;
  }

  const s1 = applyThreadStreamBatch(s0, items);
  // Original state was never mutated
  assert.equal(s0.projection?.messages.length, 1);
  assert.equal(s0.projection?.messages[0]?.text, origMsgText);
  // Final coalesced state is exact
  assert.equal(s1.projection?.messages.length, 500);
  assert.equal(s1.textDeltasApplied, 500);
  assert.equal(s1.lastSequence, seq - 1);
  const lastMsg = s1.projection?.messages[499];
  assert.equal(lastMsg?.id, 'm500');
  assert.equal(lastMsg?.streaming, false);
  assert.ok(lastMsg?.text.startsWith('Msg 500-0-1-2'));
  assert.ok(lastMsg?.text.endsWith('-498-499'));
});

test('orchestrationStreamStore LRU-evicts unsubscribed threads beyond 8 and scopes subagentTree', async () => {
  useOrchestrationStreamStore.getState().reset();
  const store = useOrchestrationStreamStore.getState();

  for (let i = 0; i < 20; i += 1) {
    const tid = `t-${i}`;
    await store.subscribeThread(tid);
    const baseSnap = makeSnapshot(1, `Body ${i}`);
    const snap: ThreadStreamItem =
      baseSnap.kind === 'snapshot'
        ? {
            ...baseSnap,
            projection: {
              ...baseSnap.projection,
              thread: makeThread(tid, null, 'running'),
              subagents: [
                {
                  id: `sub-${i}`,
                  threadId: tid,
                  parentRunId: `run-${tid}`,
                  childThreadId: `${tid}-child`,
                  nativeTaskId: `nt-${i}`,
                  label: `Scout ${i}`,
                  status: 'running',
                  result: null,
                  startedAt: '2026-12-22T10:00:00.000Z',
                  completedAt: null,
                  updatedAt: '2026-12-22T10:00:00.000Z',
                },
              ],
            },
          }
        : baseSnap;
    store.ingestStreamItems(tid, [snap]);
    await store.unsubscribeThread(tid);
  }

  const state = useOrchestrationStreamStore.getState();
  assert.equal(
    Object.keys(state.streamsByThread).length,
    MAX_RETAINED_UNSUBSCRIBED_THREADS,
  );
  assert.equal(
    Object.keys(state.threadsById).length,
    MAX_RETAINED_UNSUBSCRIBED_THREADS,
  );
  assert.equal(
    Object.keys(state.subagentsByThread).length,
    MAX_RETAINED_UNSUBSCRIBED_THREADS,
  );
  // Oldest threads evicted, most recent 8 retained
  assert.equal(state.streamsByThread['t-0'], undefined);
  assert.equal(state.streamsByThread['t-11'], undefined);
  assert.ok(state.streamsByThread['t-12']);
  assert.ok(state.streamsByThread['t-19']);

  // Subscribing to a new active thread scopes subagentTree to that active root
  await store.subscribeThread('t-active');
  const baseActiveSnap = makeSnapshot(1, 'Active');
  const activeSnap: ThreadStreamItem =
    baseActiveSnap.kind === 'snapshot'
      ? {
          ...baseActiveSnap,
          projection: {
            ...baseActiveSnap.projection,
            thread: makeThread('t-active', null, 'running'),
          },
        }
      : baseActiveSnap;
  store.ingestStreamItems('t-active', [activeSnap]);
  const scopedTree = useOrchestrationStreamStore.getState().subagentTree;
  assert.equal(scopedTree.length, 1);
  assert.equal(scopedTree[0]?.id, 't-active');

  useOrchestrationStreamStore.getState().reset();
});
