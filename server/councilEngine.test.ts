import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAndEnsureResearchPlan } from './councilEngine';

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
