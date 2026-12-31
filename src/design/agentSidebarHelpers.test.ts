import test from 'node:test';
import assert from 'node:assert/strict';
import type { SubagentTreeNode } from '../stores/orchestrationTypes';
import { mapRawStatusToSubagentDisplay } from '../stores/threadStreamReducer';
import { resolveSubagentCategory } from '../components/icons/SubagentMascotIcons';
import {
  buildAgentTreeVisualRows,
  formatAgentDisplayName,
  formatCompactAgentModel,
  getAgentRoleSubtitle,
  isAgentLiveStatus,
  summarizeAgentSwarm,
} from './agentSidebarHelpers';

function makeNode(
  partial: Partial<SubagentTreeNode> & { id: string; label: string },
): SubagentTreeNode {
  return {
    parentId: null,
    status: 'idle',
    depth: 0,
    children: [],
    totalDescendants: 0,
    activeDescendants: 0,
    ...partial,
  };
}

test('formatAgentDisplayName humanizes internal slugs and strips random hash suffixes', () => {
  assert.equal(formatAgentDisplayName('coordinator', 'coordinator'), 'Coordinator');
  assert.equal(formatAgentDisplayName('scout-primary', 'scout'), 'Primary Scout');
  assert.equal(formatAgentDisplayName('author-lead', 'author'), 'Lead Author');
  assert.equal(formatAgentDisplayName('auditor', 'auditor'), 'Citation Auditor');
  assert.equal(formatAgentDisplayName('monitor', 'monitor'), 'Run Monitor');
  assert.equal(formatAgentDisplayName('author-lead', 'author', 'Lead Manuscript Author'), 'Lead Author');
  assert.equal(formatAgentDisplayName('scout-ev-v2g-dynamic-x2av', 'scout'), 'EV V2G Dynamic Scout');
  assert.equal(formatAgentDisplayName('custom-slug', 'scout', 'Grid Reliability Lead'), 'Grid Reliability Lead');
});

test('getAgentRoleSubtitle returns concise human descriptions for known roles and briefs', () => {
  assert.equal(getAgentRoleSubtitle('auditor', 'auditor'), 'Verifies citations');
  assert.equal(getAgentRoleSubtitle('scout', 'scout-primary'), 'Source discovery');
  assert.equal(
    getAgentRoleSubtitle(undefined, 'unknown-agent', 'Analyzes battery degradation curves. Extra text.'),
    'Analyzes battery degradation curves',
  );
});

test('formatCompactAgentModel strips provider prefixes and keeps concise labels', () => {
  assert.equal(formatCompactAgentModel('coarena:gpt-6-1-sol'), 'GPT 6 1');
  assert.equal(formatCompactAgentModel('models/gemini-4-hydrogen'), 'Gemini 4 Hydrogen');
  assert.equal(formatCompactAgentModel(''), '');
});

test('isAgentLiveStatus treats idle, completed, and cancelled as non-live', () => {
  assert.equal(isAgentLiveStatus('idle'), false);
  assert.equal(isAgentLiveStatus('completed'), false);
  assert.equal(isAgentLiveStatus('cancelled'), false);
  assert.equal(isAgentLiveStatus('queued'), false);
  assert.equal(isAgentLiveStatus('running'), true);
  assert.equal(isAgentLiveStatus('streaming'), true);
  assert.equal(isAgentLiveStatus('waiting'), true);
});

test('mapRawStatusToSubagentDisplay keeps standby members idle and maps working to running', () => {
  assert.equal(mapRawStatusToSubagentDisplay('waiting', { sessionActive: false }), 'idle');
  assert.equal(mapRawStatusToSubagentDisplay('queued', { sessionActive: false }), 'idle');
  assert.equal(mapRawStatusToSubagentDisplay('stopped', { sessionActive: false }), 'idle');
  assert.equal(mapRawStatusToSubagentDisplay('working'), 'running');
  assert.equal(mapRawStatusToSubagentDisplay('waiting', { sessionActive: true }), 'waiting');
});

test('resolveSubagentCategory gives every default Council specialist a distinct icon category', () => {
  const categories = [
    resolveSubagentCategory('coordinator', null, 'coordinator'),
    resolveSubagentCategory('narrator', null, 'narrator'),
    resolveSubagentCategory('monitor', null, 'monitor'),
    resolveSubagentCategory('scout', null, 'scout-primary'),
    resolveSubagentCategory('author', null, 'author-lead'),
    resolveSubagentCategory('auditor', null, 'auditor'),
  ];
  assert.deepEqual(categories, [
    'coordinator',
    'narrator',
    'analyst',
    'scout',
    'synthesis',
    'critique',
  ]);
  assert.equal(new Set(categories).size, 6);
});

test('summarizeAgentSwarm reports Standby with zero active count when all agents are idle', () => {
  const tree: SubagentTreeNode[] = [
    makeNode({
      id: 'coord',
      label: 'coordinator',
      status: 'idle',
      depth: 0,
      children: [
        makeNode({ id: 's1', parentId: 'coord', label: 'scout-primary', status: 'idle', depth: 1 }),
        makeNode({ id: 'a1', parentId: 'coord', label: 'auditor', status: 'idle', depth: 1 }),
      ],
    }),
  ];
  const summary = summarizeAgentSwarm(tree);
  assert.equal(summary.total, 3);
  assert.equal(summary.active, 0);
  assert.equal(summary.isLive, false);
  assert.equal(summary.headline, 'Research Council');
  assert.equal(summary.subline, '3 specialists · Standby');
});

test('summarizeAgentSwarm highlights active working count during live runs', () => {
  const tree: SubagentTreeNode[] = [
    makeNode({
      id: 'coord',
      label: 'coordinator',
      status: 'running',
      depth: 0,
      children: [
        makeNode({ id: 's1', parentId: 'coord', label: 'scout-primary', status: 'streaming', depth: 1 }),
        makeNode({ id: 'a1', parentId: 'coord', label: 'auditor', status: 'completed', depth: 1 }),
      ],
    }),
  ];
  const summary = summarizeAgentSwarm(tree);
  assert.equal(summary.total, 3);
  assert.equal(summary.running, 2);
  assert.equal(summary.active, 2);
  assert.equal(summary.completed, 1);
  assert.equal(summary.isLive, true);
  assert.equal(summary.headline, 'Working');
  assert.equal(summary.subline, '2 of 3 active');
});

test('buildAgentTreeVisualRows computes sibling guides and supports activeOnly filtering', () => {
  const tree: SubagentTreeNode[] = [
    makeNode({
      id: 'coord',
      label: 'coordinator',
      status: 'running',
      depth: 0,
      children: [
        makeNode({ id: 's1', parentId: 'coord', label: 'scout-primary', status: 'running', depth: 1 }),
        makeNode({ id: 'a1', parentId: 'coord', label: 'auditor', status: 'idle', depth: 1 }),
      ],
    }),
  ];

  const allRows = buildAgentTreeVisualRows(tree, new Set(['coord']));
  assert.equal(allRows.length, 3);
  assert.equal(allRows[1].isLastSibling, false);
  assert.equal(allRows[2].isLastSibling, true);

  const activeRows = buildAgentTreeVisualRows(tree, new Set(['coord']), { activeOnly: true });
  assert.equal(activeRows.length, 2);
  assert.equal(activeRows[1].node.id, 's1');
  assert.equal(activeRows[1].isLastSibling, true);
});
