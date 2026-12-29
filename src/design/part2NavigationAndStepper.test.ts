import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  computeStickyChromeRatio,
  deriveCouncilStepperStages,
  deriveDraftAuditStepperStages,
  deriveStormStepperStages,
  formatStepperElapsed,
} from './progressStepperHelpers';

describe('Part 2 — ProgressStepper selectors & mobile sticky chrome budget', () => {
  describe('deriveCouncilStepperStages', () => {
    it('marks Plan as active when a run starts before activities stream in', () => {
      const stages = deriveCouncilStepperStages({
        activities: [],
        members: [],
        isRunning: true,
      });

      assert.equal(stages.length, 5);
      assert.deepEqual(
        stages.map((s) => [s.id, s.status]),
        [
          ['plan', 'active'],
          ['research', 'pending'],
          ['draft', 'pending'],
          ['critique', 'pending'],
          ['synthesize', 'pending'],
        ],
      );
    });

    it('advances completed stages cleanly as research, drafting, and critique progress', () => {
      const stages = deriveCouncilStepperStages({
        isRunning: true,
        activities: [
          { kind: 'plan', title: 'Decomposed research brief', status: 'completed' },
          { kind: 'search', title: 'Queried OpenAlex & PubMed', status: 'completed' },
          { kind: 'draft', title: 'Drafting evidence table', status: 'completed' },
          { kind: 'critique', title: 'Fact-checking claims', status: 'running' },
        ],
      });

      assert.deepEqual(
        stages.map((s) => [s.id, s.status]),
        [
          ['plan', 'completed'],
          ['research', 'completed'],
          ['draft', 'completed'],
          ['critique', 'active'],
          ['synthesize', 'pending'],
        ],
      );
      assert.equal(stages[3]?.detail, 'Fact-checking claims');
      assert.equal(stages[1]?.meta, '1');
    });

    it('marks all stages completed through synthesize once a run finishes cleanly', () => {
      const stages = deriveCouncilStepperStages({
        isRunning: false,
        activities: [
          { kind: 'plan', title: 'Brief framed', status: 'completed' },
          { kind: 'search', title: '12 papers fetched', status: 'completed' },
          { kind: 'synthesis', title: 'Final report assembled', status: 'completed' },
        ],
      });

      assert.ok(stages.every((s) => s.status === 'completed'));
    });

    it('surfaces an error status on the failing stage without crashing', () => {
      const stages = deriveCouncilStepperStages({
        isRunning: false,
        activities: [
          { kind: 'plan', title: 'Brief framed', status: 'completed' },
          { kind: 'search', title: 'Academic search timeout', status: 'error' },
        ],
      });

      assert.equal(stages[0]?.status, 'completed');
      assert.equal(stages[1]?.status, 'error');
      assert.equal(stages[2]?.status, 'pending');
    });
  });

  describe('deriveStormStepperStages', () => {
    it('tracks STORM FSM phases from INIT -> DECOMPOSING -> CRITIQUING -> SYNTHESIZING -> COMPLETED', () => {
      const decomposing = deriveStormStepperStages({
        stateMachineState: 'DECOMPOSING',
        dagNodes: [
          { id: 'n1', status: 'completed' },
          { id: 'n2', status: 'running' },
          { id: 'n3', status: 'pending' },
        ],
      });

      assert.deepEqual(
        decomposing.map((s) => [s.id, s.status]),
        [
          ['prepare', 'completed'],
          ['decompose', 'active'],
          ['critique', 'pending'],
          ['synthesize', 'pending'],
        ],
      );
      assert.equal(decomposing[1]?.meta, '1/3');

      const critiquing = deriveStormStepperStages({
        stateMachineState: 'CRITIQUING',
        dagNodes: [
          { id: 'n1', status: 'completed' },
          { id: 'n2', status: 'completed' },
        ],
      });
      assert.equal(critiquing[1]?.status, 'completed');
      assert.equal(critiquing[2]?.status, 'active');

      const completed = deriveStormStepperStages({
        stateMachineState: 'COMPLETED',
        dagNodes: [{ id: 'n1', status: 'completed' }],
      });
      assert.ok(completed.every((s) => s.status === 'completed'));
    });

    it('marks the interrupted stage as error on optimistic abort or FAILED state', () => {
      const aborted = deriveStormStepperStages({
        stateMachineState: 'DECOMPOSING',
        dagNodes: [{ id: 'n1', status: 'running' }],
        optimisticAborted: true,
      });

      assert.equal(aborted[0]?.status, 'completed');
      assert.equal(aborted[1]?.status, 'error');
      assert.equal(aborted[2]?.status, 'pending');
    });
  });

  describe('deriveDraftAuditStepperStages', () => {
    it('guides users cleanly from Intake -> Sources Preflight -> Claim Audit', () => {
      const initial = deriveDraftAuditStepperStages({ hasSession: false });
      assert.deepEqual(
        initial.map((s) => [s.id, s.status, s.clickable]),
        [
          ['intake', 'active', false],
          ['preflight', 'pending', false],
          ['claims', 'pending', false],
        ],
      );

      const preflighting = deriveDraftAuditStepperStages({
        hasSession: true,
        auditStatus: 'preflighting',
        preflightStreaming: true,
        totalSources: 24,
        resolvedSources: 10,
      });
      assert.equal(preflighting[0]?.status, 'completed');
      assert.equal(preflighting[1]?.status, 'active');
      assert.equal(preflighting[1]?.meta, '10/24');
      assert.equal(preflighting[2]?.status, 'pending');

      const ready = deriveDraftAuditStepperStages({
        hasSession: true,
        auditStatus: 'preflight_ready',
        totalSources: 24,
        resolvedSources: 21,
      });
      assert.equal(ready[1]?.status, 'completed');
      assert.equal(ready[2]?.clickable, true);

      const done = deriveDraftAuditStepperStages({
        hasSession: true,
        auditStatus: 'completed',
        totalSources: 24,
        resolvedSources: 24,
        completedCitations: 48,
        totalCitations: 48,
      });
      assert.ok(done.every((s) => s.status === 'completed'));
      assert.equal(done[2]?.meta, '48/48');
    });
  });

  describe('computeStickyChromeRatio & formatStepperElapsed', () => {
    it('confirms Council mobile top bar (46px) + floating bottom dock (56px) stays strictly under 15% on 844px', () => {
      const result = computeStickyChromeRatio(46, 56, 844);
      assert.equal(result.totalPx, 102);
      assert.equal(result.ratioPct, 12.1);
      assert.equal(result.withinBudget, true);
    });

    it('flags aggregate sticky chrome exceeding 15% of viewport height', () => {
      const bloated = computeStickyChromeRatio(72, 72, 844);
      assert.equal(bloated.withinBudget, false);
      assert.ok(bloated.ratioPct > 15);
    });

    it('formats elapsed durations cleanly in tabular-friendly units', () => {
      assert.equal(formatStepperElapsed(0), '0s');
      assert.equal(formatStepperElapsed(4200), '4s');
      assert.equal(formatStepperElapsed(75_000), '1m 15s');
    });
  });
});
