import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import {
  detectSampleSizeDrift,
  detectTermDriftAcrossChapters,
  extractChapterNodesDeterministic,
  linkNodesAndDetectStructuralIssues,
  scoreModality,
  type CoherenceChapterInput,
} from '../../src/council/coherenceRules';
import type { CoherenceRunRecord } from '../../src/council/coherenceTypes';
import {
  getLatestCoherenceRunByProject,
  updateCoherenceIssueStatus,
} from '../coherenceDb';
import {
  addProjectChapter,
  closeProjectsDb,
  createProject,
  setProjectsDbPathForTests,
} from '../projectsDb';
import { createCoherenceRouter } from '../routes/coherenceRoutes';
import { analyzeProjectCoherence } from './coherenceEngine';
import { FeatureRuntime } from './featureRuntime';

async function withIsolatedCoherenceEnv(
  fn: (ctx: { runtime: FeatureRuntime; tmpDir: string }) => Promise<void> | void,
): Promise<void> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-coherence-test-'));
  const dbPath = path.join(tmpDir, 'projects.db');
  setProjectsDbPathForTests(dbPath);
  const runtime = new FeatureRuntime({ l1MaxEntries: 128, l1MaxBytes: 4 * 1024 * 1024 });
  try {
    await fn({ runtime, tmpDir });
  } finally {
    runtime.clearL1();
    closeProjectsDb();
    setProjectsDbPathForTests(null);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

// ── 1. Deterministic Epistemic Hedge / Modality Scoring ───────────────────────

test('scoreModality distinguishes tentative hedges, moderate empirical verbs, and strong causal claims', () => {
  const hedgedReduce = scoreModality(
    'Digital sleep coaching may reduce chronic insomnia severity among shift nurses.',
  );
  assert.equal(hedgedReduce.modality, 'tentative');
  assert.ok(hedgedReduce.triggers.includes('may'));

  const hedgedSuggest = scoreModality(
    'Preliminary findings suggest circadian lighting is associated with lower burnout scores.',
  );
  assert.equal(hedgedSuggest.modality, 'tentative');
  assert.ok(hedgedSuggest.triggers.length > 0);

  const moderateFinding = scoreModality(
    'The longitudinal regression model indicates steady improvement in sleep efficiency.',
  );
  assert.equal(moderateFinding.modality, 'moderate');
  assert.ok(moderateFinding.triggers.includes('indicates'));

  const strongCausal = scoreModality(
    'Therefore, digital sleep coaching definitively reduces chronic insomnia and proves causal efficacy.',
  );
  assert.equal(strongCausal.modality, 'strong');
  assert.ok(
    strongCausal.triggers.includes('definitively') ||
      strongCausal.triggers.includes('proves') ||
      strongCausal.triggers.includes('reduces'),
  );
});

// ── 2. Deterministic Sample-Size Drift Detection + Attrition Guard ────────────

test('detectSampleSizeDrift flags unexplained n=142 vs n=138 drift across chapters', () => {
  const chapters: CoherenceChapterInput[] = [
    {
      chapterId: 'ch-2',
      sessionId: 'sess-2',
      title: 'Chapter 2: Methods',
      orderIndex: 1,
      markdown: [
        '## Participants',
        'We recruited n = 142 participants across three academic medical centers for the baseline trial.',
      ].join('\n\n'),
    },
    {
      chapterId: 'ch-4',
      sessionId: 'sess-4',
      title: 'Chapter 4: Discussion',
      orderIndex: 3,
      markdown: [
        '## Summary of Outcomes',
        'Across the full trial cohort (n = 138 participants), intervention adherence remained stable.',
      ].join('\n\n'),
    },
  ];

  const issues = detectSampleSizeDrift(chapters);
  assert.equal(issues.length, 1);
  assert.equal(issues[0].kind, 'sample_size_drift');
  assert.equal(issues[0].sourceChapterId, 'ch-2');
  assert.equal(issues[0].targetChapterId, 'ch-4');
  assert.match(issues[0].summary, /142/);
  assert.match(issues[0].summary, /138/);
});

test('detectSampleSizeDrift does NOT false-flag when lower chapter explains attrition or exclusions', () => {
  const chapters: CoherenceChapterInput[] = [
    {
      chapterId: 'ch-2',
      sessionId: 'sess-2',
      title: 'Chapter 2: Methods',
      orderIndex: 1,
      markdown: [
        '## Enrollment',
        'We enrolled n = 142 participants at baseline across four outpatient clinics.',
      ].join('\n\n'),
    },
    {
      chapterId: 'ch-4',
      sessionId: 'sess-4',
      title: 'Chapter 4: Results',
      orderIndex: 3,
      markdown: [
        '## Analytic Sample',
        'After excluding 4 participants lost to follow-up due to incomplete diaries, the final analytic sample comprised n = 138 participants.',
      ].join('\n\n'),
    },
  ];

  const issues = detectSampleSizeDrift(chapters);
  assert.equal(issues.length, 0);
});

test('detectSampleSizeDrift does not cross-compare intervention arm subgroup against total sample', () => {
  const chapters: CoherenceChapterInput[] = [
    {
      chapterId: 'ch-2',
      sessionId: 'sess-2',
      title: 'Chapter 2: Methods',
      orderIndex: 1,
      markdown: 'We enrolled 142 participants overall and randomized the intervention arm (n = 71).',
    },
    {
      chapterId: 'ch-3',
      sessionId: 'sess-3',
      title: 'Chapter 3: Results',
      orderIndex: 2,
      markdown: 'Within the intervention group (n = 71), mean insomnia severity declined by 4.2 points.',
    },
  ];

  const issues = detectSampleSizeDrift(chapters);
  assert.equal(issues.length, 0);
});

// ── 3. Cross-Chapter Term & Abbreviation Drift Detection ──────────────────────

test('detectTermDriftAcrossChapters catches conflicting abbreviation expansions and hyphenation drift', () => {
  const chapters: CoherenceChapterInput[] = [
    {
      chapterId: 'ch-1',
      sessionId: 'sess-1',
      title: 'Chapter 1: Introduction',
      orderIndex: 0,
      markdown: [
        '## Background',
        'Cognitive Behavioral Therapy (CBT) strengthens patient self-efficacy over twelve weeks.',
      ].join('\n\n'),
    },
    {
      chapterId: 'ch-3',
      sessionId: 'sess-3',
      title: 'Chapter 3: Evaluation',
      orderIndex: 2,
      markdown: [
        '## Assessment Protocol',
        'Participants completed Computer-Based Testing (CBT) modules measuring self efficacy at discharge.',
      ].join('\n\n'),
    },
  ];

  const issues = detectTermDriftAcrossChapters(chapters);
  assert.ok(issues.some((i) => i.kind === 'term_drift' && /CBT/.test(i.summary)));
  assert.ok(issues.some((i) => i.kind === 'term_drift' && /self-efficacy/i.test(i.summary)));
});

// ── 4. Structural Graph Linking: Orphan Aims, Unsupported Conclusions, Claim Inflation ──

test('linkNodesAndDetectStructuralIssues detects orphan aims, unsupported conclusions, and claim inflation', () => {
  const ch1: CoherenceChapterInput = {
    chapterId: 'ch-1',
    sessionId: 'sess-1',
    title: 'Chapter 1: Introduction',
    orderIndex: 0,
    markdown: [
      '## Research Aims',
      'Aim 1: We investigate whether digital sleep coaching improves insomnia latency among oncology nurses.',
      'Aim 2: We also examine hospital cafeteria sodium policy compliance across regional cafeterias.',
    ].join('\n\n'),
  };
  const ch2: CoherenceChapterInput = {
    chapterId: 'ch-2',
    sessionId: 'sess-2',
    title: 'Chapter 2: Methods',
    orderIndex: 1,
    markdown: [
      '## Study Design',
      'We conducted a longitudinal cohort study of digital sleep coaching and insomnia latency among oncology nurses (n = 142).',
    ].join('\n\n'),
  };
  const ch3: CoherenceChapterInput = {
    chapterId: 'ch-3',
    sessionId: 'sess-3',
    title: 'Chapter 3: Results',
    orderIndex: 2,
    markdown: [
      '## Primary Outcomes',
      'Preliminary results suggest digital sleep coaching may reduce insomnia latency among oncology nurses (p = 0.048).',
    ].join('\n\n'),
  };
  const ch4: CoherenceChapterInput = {
    chapterId: 'ch-4',
    sessionId: 'sess-4',
    title: 'Chapter 4: Conclusion',
    orderIndex: 3,
    markdown: [
      '## Key Conclusions',
      'In conclusion, digital sleep coaching definitively reduces insomnia latency and proves causal efficacy for oncology nurses.',
      'Therefore, robotic surgical scheduling guarantees nationwide operating room profitability.',
    ].join('\n\n'),
  };

  const allNodes = [ch1, ch2, ch3, ch4].flatMap((ch) => extractChapterNodesDeterministic(ch));
  const { edges, issues } = linkNodesAndDetectStructuralIssues(allNodes);

  // Aim 2 (cafeteria sodium policy) must be flagged as an orphan aim
  const orphanIssues = issues.filter((i) => i.kind === 'orphan_aim');
  assert.ok(
    orphanIssues.some((i) => /cafeteria|sodium/i.test(i.evidenceA)),
    `Expected cafeteria aim to be flagged as orphan; got: ${JSON.stringify(orphanIssues)}`,
  );

  // Conclusion about robotic surgical scheduling must be flagged as unsupported
  const unsupportedIssues = issues.filter((i) => i.kind === 'unsupported_conclusion');
  assert.ok(
    unsupportedIssues.some((i) => /robotic|surgical/i.test(i.evidenceA)),
    `Expected robotic surgical conclusion to be unsupported; got: ${JSON.stringify(unsupportedIssues)}`,
  );

  // Tentative result ("may reduce") -> strong conclusion ("definitively reduces") must be flagged as claim inflation
  const inflationIssues = issues.filter((i) => i.kind === 'claim_inflation');
  assert.ok(
    inflationIssues.length >= 1,
    `Expected claim_inflation issue; edges=${JSON.stringify(edges)}, issues=${JSON.stringify(issues)}`,
  );
  assert.ok(edges.some((e) => e.relation === 'inflates'));
});

// ── 5. Per-Chapter Incremental Cache Reuse (Editing Ch. 4 Re-extracts ONLY Ch. 4) ──

test('analyzeProjectCoherence caches per-chapter extraction by content_hash so editing Ch. 4 re-extracts only Ch. 4', async () => {
  await withIsolatedCoherenceEnv(async ({ runtime }) => {
    const project = createProject({ title: 'Sleep Coaching Dissertation', kind: 'thesis' });
    const ch1 = addProjectChapter(project.id, {
      sessionId: 'sess-ch1',
      title: 'Chapter 1: Introduction',
    });
    const ch2 = addProjectChapter(project.id, {
      sessionId: 'sess-ch2',
      title: 'Chapter 2: Methods',
    });
    const ch3 = addProjectChapter(project.id, {
      sessionId: 'sess-ch3',
      title: 'Chapter 3: Results',
    });
    const ch4 = addProjectChapter(project.id, {
      sessionId: 'sess-ch4',
      title: 'Chapter 4: Discussion',
    });

    const markdownBySession = new Map<string, string>([
      [
        ch1.sessionId,
        '## Aims\nWe investigate whether Cognitive Behavioral Therapy (CBT) improves insomnia severity in shift nurses.\nWe also examine parking garage architecture.',
      ],
      [
        ch2.sessionId,
        '## Methods\nWe recruited n = 142 participants for a longitudinal Cognitive Behavioral Therapy (CBT) insomnia severity study.',
      ],
      [
        ch3.sessionId,
        '## Results\nFindings suggest Cognitive Behavioral Therapy (CBT) may reduce insomnia severity among shift nurses (p = 0.04).',
      ],
      [
        ch4.sessionId,
        '## Discussion\nAcross n = 138 participants, Cognitive Behavioral Therapy (CBT) definitively reduces insomnia severity and proves efficacy.',
      ],
    ]);

    const extractedChapterIds: string[] = [];
    const deps = {
      runtime,
      loadChapterMarkdown: (sessionId: string) => markdownBySession.get(sessionId) ?? '',
      extractChapterNodes: async (chapter: CoherenceChapterInput) => {
        extractedChapterIds.push(chapter.chapterId);
        return {
          nodes: extractChapterNodesDeterministic(chapter),
          usedLlm: false,
        };
      },
    };

    // Run 1: all 4 chapters extracted cold
    const run1 = await analyzeProjectCoherence(
      { projectId: project.id, offlineOnly: true },
      undefined,
      deps,
    );
    assert.equal(extractedChapterIds.length, 4);
    assert.equal(run1.stats?.cachedChapters, 0);
    assert.ok(run1.issues.some((i) => i.kind === 'sample_size_drift'));
    assert.ok(run1.issues.some((i) => i.kind === 'claim_inflation'));
    assert.ok(run1.issues.some((i) => i.kind === 'orphan_aim'));

    // Mark an issue resolved in SQLite and verify persistence across subsequent re-analysis
    const orphanIssue = run1.issues.find((i) => i.kind === 'orphan_aim')!;
    const patched = updateCoherenceIssueStatus(run1.id, orphanIssue.id, {
      status: 'resolved',
      resolvedNote: 'Moved parking garage section to appendix.',
    });
    assert.ok(patched);
    assert.equal(patched.issue.status, 'resolved');

    // Edit ONLY Chapter 4, leaving Chapters 1–3 identical
    extractedChapterIds.length = 0;
    markdownBySession.set(
      ch4.sessionId,
      '## Discussion\nAcross n = 138 participants, our findings suggest Cognitive Behavioral Therapy (CBT) may modestly reduce insomnia severity.',
    );

    const run2 = await analyzeProjectCoherence(
      { projectId: project.id, offlineOnly: true },
      undefined,
      deps,
    );

    // Crucial invariant: ONLY Chapter 4 was re-extracted; Chapters 1-3 hit cache!
    assert.deepEqual(extractedChapterIds, [ch4.id]);
    assert.equal(run2.stats?.cachedChapters, 3);
    assert.equal(run2.chapters.filter((c) => c.cached).length, 3);
    assert.equal(run2.chapters.find((c) => c.chapterId === ch4.id)?.cached, false);

    // Claim inflation should now be gone after softening Ch. 4 wording!
    assert.equal(
      run2.issues.some((i) => i.kind === 'claim_inflation'),
      false,
    );

    // Previously resolved orphan aim issue status is preserved!
    const preservedOrphan = run2.issues.find((i) => i.id === orphanIssue.id);
    assert.equal(preservedOrphan?.status, 'resolved');

    // Latest saved run in SQLite matches run2
    const latest = getLatestCoherenceRunByProject(project.id);
    assert.equal(latest?.id, run2.id);
  });
});

// ── 6. Express API Integration Tests (SSE Analyze, Latest + Stale, Issue PATCH) ──

test('Express coherence routes stream SSE analysis, report latest+stale status, and persist issue resolution', async () => {
  await withIsolatedCoherenceEnv(async ({ runtime }) => {
    const project = createProject({ title: 'Clinical Trial Manuscript', kind: 'paper' });
    const ch1 = addProjectChapter(project.id, {
      sessionId: 'api-s1',
      title: 'Chapter 1: Methods',
    });
    const ch2 = addProjectChapter(project.id, {
      sessionId: 'api-s2',
      title: 'Chapter 2: Conclusion',
    });

    const docs = new Map<string, string>([
      [
        ch1.sessionId,
        '## Methods\nWe enrolled n = 120 patients in a trial of Mindfulness-Based Stress Reduction (MBSR).\n## Results\nPreliminary results suggest MBSR may reduce cortisol levels.',
      ],
      [
        ch2.sessionId,
        '## Conclusion\nIn our final report of n = 114 patients, MBSR definitively reduces cortisol levels and proves long-term remission.',
      ],
    ]);

    const app = express();
    app.use(express.json());
    app.use(
      '/api/coherence',
      createCoherenceRouter({
        engineDeps: {
          runtime,
          loadChapterMarkdown: (sid) => docs.get(sid) ?? '',
        },
      }),
    );

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      // 1. Latest before any run returns run: null
      const beforeRes = await fetch(`${baseUrl}/api/coherence/${project.id}/latest`);
      assert.equal(beforeRes.status, 200);
      const beforeJson = (await beforeRes.json()) as { ok: boolean; run: CoherenceRunRecord | null; stale: boolean };
      assert.equal(beforeJson.ok, true);
      assert.equal(beforeJson.run, null);
      assert.equal(beforeJson.stale, false);

      // 2. POST SSE analyze streams progress + done events
      const sseRes = await fetch(`${baseUrl}/api/coherence/${project.id}/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
        body: JSON.stringify({ offlineOnly: true }),
      });
      assert.equal(sseRes.status, 200);
      assert.match(sseRes.headers.get('content-type') ?? '', /text\/event-stream/);
      const sseBody = await sseRes.text();
      assert.match(sseBody, /event: progress/);
      assert.match(sseBody, /event: done/);

      // 3. GET latest returns the persisted run with stale: false
      const latestRes = await fetch(`${baseUrl}/api/coherence/${project.id}/latest`);
      assert.equal(latestRes.status, 200);
      const latestJson = (await latestRes.json()) as {
        ok: boolean;
        run: CoherenceRunRecord;
        stale: boolean;
      };
      assert.ok(latestJson.run);
      assert.equal(latestJson.stale, false);
      assert.ok(latestJson.run.issues.length >= 1);

      // 4. PATCH issue status -> resolved
      const targetIssue = latestJson.run.issues[0];
      const patchRes = await fetch(
        `${baseUrl}/api/coherence/${latestJson.run.id}/issue/${targetIssue.id}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: 'resolved', resolvedNote: 'Reconciled cohort count.' }),
        },
      );
      assert.equal(patchRes.status, 200);
      const patchJson = (await patchRes.json()) as {
        ok: boolean;
        issue: { id: string; status: string; resolvedNote?: string };
      };
      assert.equal(patchJson.ok, true);
      assert.equal(patchJson.issue.status, 'resolved');
      assert.equal(patchJson.issue.resolvedNote, 'Reconciled cohort count.');

      // Invalid PATCH payload rejected with 400 by Zod v4
      const badPatch = await fetch(
        `${baseUrl}/api/coherence/${latestJson.run.id}/issue/${targetIssue.id}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: 'not_a_valid_status' }),
        },
      );
      assert.equal(badPatch.status, 400);

      // 5. Editing a chapter flips stale -> true
      docs.set(ch2.sessionId, `${docs.get(ch2.sessionId)}\nAdded follow-up note.`);
      const staleRes = await fetch(`${baseUrl}/api/coherence/${project.id}/latest`);
      const staleJson = (await staleRes.json()) as { stale: boolean };
      assert.equal(staleJson.stale, true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

test('detectTermDriftAcrossChapters single-pass scanner preserves same-sentence priority, closed/open drift, and 6-issue cap', () => {
  const chapters: CoherenceChapterInput[] = [
    {
      chapterId: 'ch-1',
      sessionId: 's-1',
      title: 'Chapter 1',
      orderIndex: 0,
      markdown: [
        '## Terms',
        // Same sentence contains open form BEFORE hyphenated form: hyphenated must win priority!
        'Participants rated well being and Self-Efficacy alongside decision-making, bio-feedback, neuro-plasticity, sleep-hygiene, stress-buffering, and coping-style.',
      ].join('\n\n'),
    },
    {
      chapterId: 'ch-2',
      sessionId: 's-2',
      title: 'Chapter 2',
      orderIndex: 1,
      markdown: [
        '## Follow-up',
        'Later ratings reported wellbeing, self efficacy, decision making, biofeedback, neuroplasticity, sleep hygiene, stress buffering, and coping style.',
      ].join('\n\n'),
    },
  ];

  const issues = detectTermDriftAcrossChapters(chapters);
  const formIssues = issues.filter((i) => i.id.startsWith('issue-term-form-'));
  // Cap at 6 compound drift issues max
  assert.equal(formIssues.length, 6);
  // Preserves exact original casing ("Self-Efficacy" -> "self efficacy")
  const selfEff = formIssues.find((i) => /Self-Efficacy/.test(i.summary));
  assert.ok(selfEff, 'Expected original casing Self-Efficacy in summary');
  assert.match(selfEff.summary, /self efficacy/);
});
