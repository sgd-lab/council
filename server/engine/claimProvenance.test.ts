import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import http from 'node:http';
import type { CouncilSession, EvidenceRecord } from '../../src/council/types';
import {
  closeChatsDb,
  deleteClaimReview,
  deleteCouncilSessionFromDb,
  getClaimReview,
  listClaimReviews,
  saveCouncilSessionToDb,
  setAppSetting,
  setChatsDbPathForTests,
  upsertClaimReview,
} from '../chatsDb';
import {
  buildReviewerFeedbackPromptBlock,
  buildSentenceProvenance,
  extractReportSentences,
  getClaimContradictions,
  loadReviewerFeedbackPromptBlock,
} from './claimProvenance';
import { handleChatQa, handleReportEdit, handleTargetedResearchAppend } from './reportUpdateHandler';
import { computeSentenceHash, computeStableClaimId } from '../verification/claimExtractor';
import { runFullManuscriptClaimAudit } from '../epistemicEngine';
import { createProvenanceRouter } from '../routes/provenanceRoutes';

function makeEvidence(overrides: Partial<EvidenceRecord> & { id: string }): EvidenceRecord {
  return {
    provider: 'openalex',
    query: 'battery recycling',
    url: `https://nature.com/articles/${overrides.id}`,
    title: `Study ${overrides.id}`,
    rawSnippet: `Snippet for ${overrides.id}`,
    extractedFacts: [],
    retrievedBy: 'scout-1',
    retrievedAt: '2026-12-20T00:00:00.000Z',
    ...overrides,
  };
}

function makeFixtureSession(overrides?: Partial<CouncilSession>): CouncilSession {
  const markdown = [
    '# Solid-State Battery Clinical & Energy Review',
    '',
    '## 01. Executive Findings',
    '',
    'Solid-state cells achieved 92% capacity retention after 1,000 cycles in pilot trials [ev-1].',
    'Clinical cohort studies observed a 24% mortality reduction with protocol A, contrasting with protocol B [ev-2, ev-3].',
    'Regional grid storage deployments grew by 48% in 2025 without an inline citation.',
    'The following section outlines limitations.',
    '',
    '```council-visual',
    '{"kind":"echarts","title":"Should be skipped 99%"}',
    '```',
    '',
    '## 02. Safety & Retractions',
    '',
    'Legacy thermal claims rely on a retracted study [ev-4].',
    '',
    '## References',
    '',
    '- [ev-1] Study 1 https://nature.com/articles/ev-1',
  ].join('\n');

  const evidence: EvidenceRecord[] = [
    makeEvidence({
      id: 'ev-1',
      title: 'High-Retention Solid-State Electrolytes',
      doi: '10.1038/s41586-025-00001-1',
      epistemicTier: 1,
      vaultDocId: 'doc-vault-1',
      vaultPageNumber: 7,
      rawSnippet: 'Pilot cells retained 92% capacity after 1,000 charge-discharge cycles.',
    }),
    makeEvidence({
      id: 'ev-2',
      title: 'Protocol A Clinical Mortality Cohort',
      url: 'https://thelancet.com/journals/ev-2',
      epistemicTier: 1,
      rawSnippet: 'Protocol A reduced patient mortality rate by 24% over 12 months.',
      citationStance: {
        supporting: 2,
        contrasting: 1,
        mentioning: 0,
        excerpts: [
          {
            stance: 'contrasting',
            fromTitle: 'Independent Replication Trial',
            fromEvidenceId: 'ev-3',
            quote: 'Protocol A showed no reduction in mortality rate (61% vs baseline).',
          },
        ],
      },
    }),
    makeEvidence({
      id: 'ev-3',
      title: 'Independent Replication Trial on Mortality',
      url: 'https://nejm.org/doi/ev-3',
      epistemicTier: 1,
      rawSnippet: 'Across three hospitals, mortality rate changed by 61% and did not improve compared to control.',
    }),
    makeEvidence({
      id: 'ev-4',
      title: 'Withdrawn Thermal Stability Note',
      url: 'https://example.org/ev-4',
      isRetracted: true,
      retractionNote: 'Fabricated calorimetry curves',
      rawSnippet: 'Thermal runaway was eliminated at 250 C.',
    }),
  ];

  const firstSentence =
    'Solid-state cells achieved 92% capacity retention after 1,000 cycles in pilot trials [ev-1].';
  const secondSentence =
    'Clinical cohort studies observed a 24% mortality reduction with protocol A, contrasting with protocol B [ev-2, ev-3].';

  return {
    id: 'council-ws9-test',
    title: 'Solid-State Battery Clinical & Energy Review',
    researchBrief: 'Test provenance session',
    status: 'done',
    orchestrationStage: 'done',
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T01:00:00.000Z',
    defaultModel: 'gemini-2.5-flash',
    defaultThinkingLevel: 'HIGH',
    boardSeq: 2,
    channels: [{ name: 'main', topic: 'Main', createdBy: 'user', createdAt: '2026-12-20T00:00:00.000Z', archived: false }],
    members: [
      {
        name: 'author-1',
        chessPiece: 'queen',
        role: 'author',
        title: 'Lead Author',
        brief: 'Draft report',
        state: 'waiting',
        model: 'openai:gpt-4o',
        channels: ['drafting'],
        ownedSections: ['01-executive-findings', '02-safety-retractions'],
        workspace: 'inherit',
        wakeMode: 'mentions',
        waitSince: 0,
        lastReadSeq: 0,
        lastPostSeq: null,
        lastPostTime: null,
        addedBy: 'coordinator',
        addedAt: '2026-12-20T00:00:00.000Z',
        turnCount: 1,
        conversation: [],
      },
      {
        name: 'auditor-1',
        chessPiece: 'bishop',
        role: 'auditor',
        title: 'Auditor',
        brief: 'Verify claims',
        state: 'waiting',
        model: 'anthropic:claude-3-7-sonnet',
        channels: ['verification'],
        ownedSections: [],
        workspace: 'inherit',
        wakeMode: 'mentions',
        waitSince: 0,
        lastReadSeq: 0,
        lastPostSeq: null,
        lastPostTime: null,
        addedBy: 'coordinator',
        addedAt: '2026-12-20T00:00:00.000Z',
        turnCount: 1,
        conversation: [],
      },
    ],
    board: [],
    sections: [
      {
        slug: '01-executive-findings',
        title: '01. Executive Findings',
        owner: 'author-1',
        order: 1,
        status: 'in_audit',
        content: markdown,
        wordCount: 80,
        evidenceIds: ['ev-1', 'ev-2', 'ev-3'],
        updatedAt: '2026-12-20T01:00:00.000Z',
        revision: 1,
        producingModel: 'openai:gpt-4o',
        auditorModel: 'anthropic:claude-3-7-sonnet',
      },
    ],
    evidence,
    citations: [
      {
        id: 'chk-1',
        sectionSlug: '01-executive-findings',
        claimText: firstSentence,
        evidenceId: 'ev-1',
        verdict: 'verified',
        granularVerdict: 'supported',
        verificationPath: 'local_fast_path',
        confidence: 0.94,
        producingModel: 'openai:gpt-4o',
        auditorModel: 'anthropic:claude-3-7-sonnet',
        auditor: 'auditor-1',
        auditorNote: 'Exact 92% retention figure confirmed on p.7.',
        checkedAt: '2026-12-20T01:05:00.000Z',
        claimId: computeStableClaimId('01-executive-findings', firstSentence),
        sentenceHash: computeSentenceHash(firstSentence),
      },
      {
        id: 'chk-2',
        sectionSlug: '01-executive-findings',
        claimText: secondSentence,
        evidenceId: 'ev-2',
        verdict: 'contradicted',
        granularVerdict: 'contradicted',
        verificationPath: 'llm_frontier',
        confidence: 0.89,
        producingModel: 'openai:gpt-4o',
        auditorModel: 'anthropic:claude-3-7-sonnet',
        auditor: 'auditor-1',
        auditorNote: 'Replication trial contradicts mortality reduction claim.',
        checkedAt: '2026-12-20T01:06:00.000Z',
        claimId: computeStableClaimId('01-executive-findings', secondSentence),
        sentenceHash: computeSentenceHash(secondSentence),
      },
    ],
    chat: [],
    report: {
      title: 'Solid-State Battery Clinical & Energy Review',
      markdown,
      updatedAt: '2026-12-20T01:00:00.000Z',
      revision: 3,
      wordCount: 95,
      producingModel: 'openai:gpt-4o',
      auditorModel: 'anthropic:claude-3-7-sonnet',
    },
    stormRoundtable: {
      generatedAt: '2026-12-20T01:00:00.000Z',
      personas: [],
      consensusPoints: [],
      unresolvedTensions: [
        {
          topic: 'Mortality reduction generalizability',
          positionA: 'Protocol A reduced mortality by 24%',
          positionB: 'Independent replication showed no mortality benefit',
          evidenceIds: ['ev-2', 'ev-3'],
        },
      ],
      blindSpots: [],
      targetedFollowUpQueries: [],
    },
    view: {
      version: 1,
      as_of_seq: 0,
      updated_at: '2026-12-20T01:00:00.000Z',
      goal: { title: 'Test', line: 'Test' },
      headline: 'Test',
      running_summary: 'Test',
      phase: { label: 'Done', index: 4, total: 4 },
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
      intervalSeconds: 30,
      tickCount: 0,
      quietTicks: 0,
      lastTickAt: null,
      lastStallSignature: null,
      alertsForCurrentStall: 0,
      ticksSinceLastAlert: 0,
      repingedMembers: [],
    },
    providerPolicy: { mode: 'auto', enabledProviders: ['openalex'], fallbackToGoogleSearch: true },
    ...overrides,
  };
}

function startTestServer(sessionRef: { current: CouncilSession }): Promise<{
  baseUrl: string;
  close: () => Promise<void>;
}> {
  const app = express();
  app.use(express.json());
  app.use(
    createProvenanceRouter({
      sessionResolver: (id) => (id === sessionRef.current.id ? sessionRef.current : null),
    }),
  );
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () =>
          new Promise<void>((done) => {
            server.close(() => done());
          }),
      });
    });
  });
}

describe('WS9 claim-level provenance, disagreement detection, reviews & HTTP API', () => {
  beforeEach(() => {
    setChatsDbPathForTests(':memory:');
  });

  afterEach(() => {
    closeChatsDb();
    setChatsDbPathForTests(null);
  });

  it('extracts factual sentences stably while skipping code fences and trailing References', () => {
    const session = makeFixtureSession();
    const extracted = extractReportSentences(session.report.markdown);
    assert.ok(extracted.length >= 4);
    assert.equal(
      extracted.some((s) => s.sentenceText.includes('Should be skipped 99%')),
      false,
      'Must skip fenced council-visual JSON blocks',
    );
    assert.equal(
      extracted.some((s) => s.sentenceText.includes('Study 1 https://nature.com')),
      false,
      'Must skip trailing References section',
    );

    const extractedAgain = extractReportSentences(session.report.markdown);
    assert.deepEqual(
      extracted.map((s) => ({ id: s.claimId, hash: s.sentenceHash })),
      extractedAgain.map((s) => ({ id: s.claimId, hash: s.sentenceHash })),
      'Claim IDs and sentence hashes must be deterministic',
    );
  });

  it('links sentences to sources, passages, verdicts, confidence, producing/auditor models, and detects conflicts', () => {
    const session = makeFixtureSession();
    saveCouncilSessionToDb(session);

    const provenance = buildSentenceProvenance(session);
    assert.equal(provenance.councilId, session.id);
    assert.equal(provenance.reportRevision, 3);
    assert.ok(provenance.summary.factualSentences >= 4);
    assert.equal(provenance.summary.supportedCount, 1);
    assert.ok(provenance.summary.disagreementCount >= 2, 'Expected conflict signals on ev-2/ev-3 and retracted ev-4');
    assert.deepEqual(provenance.summary.producingModels, ['openai:gpt-4o']);
    assert.deepEqual(provenance.summary.auditorModels, ['anthropic:claude-3-7-sonnet']);

    // Supported claim check
    const supported = provenance.sentences.find((s) => s.sentenceText.includes('92% capacity retention'));
    assert.ok(supported);
    assert.equal(supported.auditVerdict, 'supported');
    assert.equal(supported.confidence, 0.94);
    assert.equal(supported.producingModel, 'openai:gpt-4o');
    assert.equal(supported.auditorModel, 'anthropic:claude-3-7-sonnet');
    assert.equal(supported.hasDisagreement, false);
    assert.equal(supported.sources.length, 1);
    assert.equal(supported.sources[0].pageNumber, 7);
    assert.equal(supported.sources[0].doi, '10.1038/s41586-025-00001-1');

    // Disagreement claim check (NLI contradicted + contrasting stance + STORM tension + numeric conflict)
    const conflicted = provenance.sentences.find((s) => s.sentenceText.includes('24% mortality reduction'));
    assert.ok(conflicted);
    assert.equal(conflicted.auditVerdict, 'contradicted');
    assert.equal(conflicted.hasDisagreement, true);
    const kinds = new Set(conflicted.contradictingEvidence.map((c) => c.kind));
    assert.ok(kinds.has('nli_contradicted'));
    assert.ok(kinds.has('citation_stance'));
    assert.ok(kinds.has('storm_tension'));
    assert.ok(kinds.has('numeric_conflict'));

    // Retracted claim check
    const retracted = provenance.sentences.find((s) => s.sentenceText.includes('retracted study'));
    assert.ok(retracted);
    assert.equal(retracted.auditVerdict, 'retracted');
    assert.equal(retracted.hasDisagreement, true);
    assert.ok(retracted.contradictingEvidence.some((c) => c.kind === 'retracted'));

    // Uncited factual claim check
    const uncited = provenance.sentences.find((s) => s.sentenceText.includes('grew by 48% in 2025'));
    assert.ok(uncited);
    assert.equal(uncited.auditVerdict, 'uncited_claim');
    assert.equal(uncited.evidenceIds.length, 0);

    // Contradiction endpoint helper
    const contradictionPayload = getClaimContradictions(session, conflicted.claimId);
    assert.ok(contradictionPayload);
    assert.equal(contradictionPayload.hasDisagreement, true);
    assert.ok(contradictionPayload.contradictingEvidence.length >= 3);
  });

  it('stamps claimId, sentenceHash, producingModel & auditorModel inside runFullManuscriptClaimAudit', async () => {
    const session = makeFixtureSession();
    const res = await runFullManuscriptClaimAudit({
      markdown: '## Findings\n\nPilot cells retained 92% capacity after 1,000 charge-discharge cycles [ev-1].',
      evidence: session.evidence,
      model: 'anthropic:claude-3-7-sonnet',
      producingModel: 'openai:gpt-4o',
      auditorModel: 'anthropic:claude-3-7-sonnet',
      auditorName: 'auditor-1',
      enableLocalFastPath: true,
      callModel: async () => ({
        text: JSON.stringify({
          results: [{ claimIndex: 0, verdict: 'supported', auditorNote: 'Verified verbatim.' }],
        }),
        usedModel: 'anthropic:claude-3-7-sonnet',
        durationMs: 12,
      }),
    });
    assert.equal(res.checks.length, 1);
    assert.ok(res.checks[0].claimId?.startsWith('clm-'));
    assert.equal(res.checks[0].sentenceHash?.length, 16);
    assert.equal(res.checks[0].producingModel, 'openai:gpt-4o');
    assert.equal(res.checks[0].auditorModel, 'anthropic:claude-3-7-sonnet');
  });

  it('persists claim_reviews CRUD, marks stale reviews on text edit, and cleans up on delete', () => {
    const session = makeFixtureSession();
    saveCouncilSessionToDb(session);

    const provenance = buildSentenceProvenance(session);
    const target = provenance.sentences[0];

    const saved = upsertClaimReview({
      councilId: session.id,
      claimId: target.claimId,
      sentenceHash: target.sentenceHash,
      sentenceText: target.sentenceText,
      decision: 'approved',
      note: 'Confirmed against table 2',
      evidenceIds: target.evidenceIds,
    });
    assert.equal(saved.decision, 'approved');
    assert.equal(saved.reviewer, 'local-user');

    // Update same (council_id, claim_id) -> upsert replaces decision preserving single row
    const updated = upsertClaimReview({
      councilId: session.id,
      claimId: target.claimId,
      sentenceHash: 'drifted-hash-000',
      sentenceText: target.sentenceText,
      decision: 'needs_revision',
      note: 'Narrow pilot scope',
      evidenceIds: target.evidenceIds,
    });
    assert.equal(updated.decision, 'needs_revision');
    assert.equal(listClaimReviews(session.id).length, 1);
    assert.equal(getClaimReview(session.id, target.claimId)?.note, 'Narrow pilot scope');

    // Drifted sentenceHash surfaces as stale
    const afterDrift = buildSentenceProvenance(session);
    const driftedSentence = afterDrift.sentences.find((s) => s.claimId === target.claimId);
    assert.equal(driftedSentence?.reviewStale, true);
    assert.equal(afterDrift.summary.staleReviewCount, 1);

    // Delete single review
    assert.equal(deleteClaimReview(session.id, target.claimId), true);
    assert.equal(listClaimReviews(session.id).length, 0);

    // Re-insert and verify deleteCouncilSessionFromDb removes it cleanly
    upsertClaimReview({
      councilId: session.id,
      claimId: target.claimId,
      sentenceHash: target.sentenceHash,
      sentenceText: target.sentenceText,
      decision: 'rejected',
      note: 'Remove claim',
      evidenceIds: target.evidenceIds,
    });
    deleteCouncilSessionFromDb(session.id);
    assert.equal(listClaimReviews(session.id).length, 0);
  });

  it('injects rejected, needs_revision & approved reviewer decisions into later reportUpdateHandler prompts', async () => {
    const session = makeFixtureSession();
    saveCouncilSessionToDb(session);

    const provenance = buildSentenceProvenance(session);
    const approvedClaim = provenance.sentences.find((s) => s.sentenceText.includes('92% capacity retention'))!;
    const rejectedClaim = provenance.sentences.find((s) => s.sentenceText.includes('retracted study'))!;
    const revClaim = provenance.sentences.find((s) => s.sentenceText.includes('24% mortality reduction'))!;

    upsertClaimReview({
      councilId: session.id,
      claimId: approvedClaim.claimId,
      sentenceHash: approvedClaim.sentenceHash,
      sentenceText: approvedClaim.sentenceText,
      decision: 'approved',
      note: 'Preserve exact metric',
      evidenceIds: approvedClaim.evidenceIds,
    });
    upsertClaimReview({
      councilId: session.id,
      claimId: rejectedClaim.claimId,
      sentenceHash: rejectedClaim.sentenceHash,
      sentenceText: rejectedClaim.sentenceText,
      decision: 'rejected',
      note: 'Retracted paper — drop completely',
      evidenceIds: rejectedClaim.evidenceIds,
    });
    upsertClaimReview({
      councilId: session.id,
      claimId: revClaim.claimId,
      sentenceHash: revClaim.sentenceHash,
      sentenceText: revClaim.sentenceText,
      decision: 'needs_revision',
      note: 'Qualify with replication null result',
      evidenceIds: revClaim.evidenceIds,
    });

    const block = loadReviewerFeedbackPromptBlock(session.id);
    assert.ok(block.includes('REJECTED CLAIMS'));
    assert.ok(block.includes('Retracted paper — drop completely'));
    assert.ok(block.includes('NEEDS REVISION'));
    assert.ok(block.includes('Qualify with replication null result'));
    assert.ok(block.includes('APPROVED CLAIMS'));
    assert.ok(block.includes('Preserve exact metric'));

    // Also test pure formatter
    assert.equal(buildReviewerFeedbackPromptBlock([]), '');

    const capturedPrompts: string[] = [];
    const mockDeps = {
      broadcastSession: () => {},
      saveRevisionSnapshot: () => ({ id: 'rev-1', councilId: session.id, revision: 4, markdown: '', label: '', author: '', summary: '', wordCount: 0, createdAt: '' }),
      runScoutSearch: async () => [],
      callModel: async (params: { systemInstruction?: string; contents?: string }) => {
        capturedPrompts.push(`${params.systemInstruction ?? ''}\n${params.contents ?? ''}`);
        return {
          text: '## 01. Executive Findings\n\nUpdated text [ev-1].',
          usedModel: 'openai:gpt-4o-mini',
          durationMs: 10,
          truncated: false,
        };
      },
    };

    const controller = new AbortController();
    await handleChatQa({
      session,
      prompt: 'Summarize the findings',
      assistantMsgId: 'msg-qa',
      model: 'openai:gpt-4o-mini',
      thinkingLevel: 'LOW',
      classification: { intent: 'chat_qa', confidence: 'high', reason: 'test', explicitOverride: false, isMultiTopicPrompt: false },
      signal: controller.signal,
      deps: mockDeps,
    });
    await handleReportEdit({
      session,
      prompt: 'Tighten section 1',
      assistantMsgId: 'msg-edit',
      model: 'openai:gpt-4o-mini',
      thinkingLevel: 'LOW',
      classification: { intent: 'report_edit', editSubKind: 'section_edit', targetSectionHint: '01. Executive Findings', confidence: 'high', reason: 'test', explicitOverride: false, isMultiTopicPrompt: false },
      signal: controller.signal,
      deps: mockDeps,
    });
    await handleTargetedResearchAppend({
      session,
      prompt: 'Research battery recycling and append section',
      assistantMsgId: 'msg-append',
      model: 'openai:gpt-4o-mini',
      thinkingLevel: 'LOW',
      classification: { intent: 'targeted_research_append', confidence: 'high', reason: 'test', explicitOverride: false, isMultiTopicPrompt: false },
      signal: controller.signal,
      deps: mockDeps,
    });

    assert.equal(capturedPrompts.length, 3);
    for (const [idx, combined] of capturedPrompts.entries()) {
      assert.ok(
        combined.includes('REJECTED CLAIMS') &&
          combined.includes('Retracted paper — drop completely') &&
          combined.includes('APPROVED CLAIMS') &&
          combined.includes('Preserve exact metric'),
        `Expected reviewer decisions injected into call #${idx + 1}`,
      );
    }

    // Setting provenance.injectClaimReviewsIntoPrompts = false disables injection cleanly
    setAppSetting('provenance.injectClaimReviewsIntoPrompts', false);
    assert.equal(loadReviewerFeedbackPromptBlock(session.id), '');
  });

  it('round-trips provenance, contradictions, and claim-review HTTP REST routes', async () => {
    const session = makeFixtureSession();
    saveCouncilSessionToDb(session);
    const ref = { current: session };
    const { baseUrl, close } = await startTestServer(ref);

    try {
      // 404 unknown council
      const missingRes = await fetch(`${baseUrl}/api/councils/does-not-exist/provenance`);
      assert.equal(missingRes.status, 404);

      // GET provenance
      const provRes = await fetch(`${baseUrl}/api/councils/${session.id}/provenance`);
      assert.equal(provRes.status, 200);
      const prov = (await provRes.json()) as {
        sentences: Array<{ claimId: string; sentenceHash: string; sentenceText: string; hasDisagreement: boolean; evidenceIds: string[] }>;
        summary: { disagreementCount: number; approvedCount: number; rejectedCount: number };
      };
      assert.ok(prov.sentences.length >= 4);
      assert.ok(prov.summary.disagreementCount >= 2);

      const conflicted = prov.sentences.find((s) => s.sentenceText.includes('24% mortality reduction'))!;
      // GET contradictions
      const conRes = await fetch(
        `${baseUrl}/api/councils/${session.id}/claims/${encodeURIComponent(conflicted.claimId)}/contradictions`,
      );
      assert.equal(conRes.status, 200);
      const con = (await conRes.json()) as { hasDisagreement: boolean; contradictingEvidence: unknown[] };
      assert.equal(con.hasDisagreement, true);
      assert.ok(con.contradictingEvidence.length >= 3);

      // 404 unknown claim
      const badClaimRes = await fetch(
        `${baseUrl}/api/councils/${session.id}/claims/clm-missing/contradictions`,
      );
      assert.equal(badClaimRes.status, 404);

      // 400 invalid decision
      const invalidPut = await fetch(
        `${baseUrl}/api/councils/${session.id}/claim-reviews/${encodeURIComponent(conflicted.claimId)}`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sentenceHash: conflicted.sentenceHash,
            sentenceText: conflicted.sentenceText,
            decision: 'maybe',
          }),
        },
      );
      assert.equal(invalidPut.status, 400);

      // PUT valid decision
      const putRes = await fetch(
        `${baseUrl}/api/councils/${session.id}/claim-reviews/${encodeURIComponent(conflicted.claimId)}`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sentenceHash: conflicted.sentenceHash,
            sentenceText: conflicted.sentenceText,
            decision: 'rejected',
            note: 'Conflicted by independent replication',
            evidenceIds: conflicted.evidenceIds,
          }),
        },
      );
      assert.equal(putRes.status, 200);
      const putBody = (await putRes.json()) as {
        review: { decision: string; note: string };
        summary: { rejectedCount: number };
      };
      assert.equal(putBody.review.decision, 'rejected');
      assert.equal(putBody.summary.rejectedCount, 1);

      // GET reviews (all & filtered)
      const listRes = await fetch(
        `${baseUrl}/api/councils/${session.id}/claim-reviews?decision=rejected`,
      );
      assert.equal(listRes.status, 200);
      const listBody = (await listRes.json()) as {
        reviews: Array<{ claimId: string }>;
        counts: { rejected: number; total: number };
      };
      assert.equal(listBody.reviews.length, 1);
      assert.equal(listBody.counts.rejected, 1);

      // DELETE review
      const delRes = await fetch(
        `${baseUrl}/api/councils/${session.id}/claim-reviews/${encodeURIComponent(conflicted.claimId)}`,
        { method: 'DELETE' },
      );
      assert.equal(delRes.status, 200);
      const delBody = (await delRes.json()) as { deleted: boolean; summary: { rejectedCount: number } };
      assert.equal(delBody.deleted, true);
      assert.equal(delBody.summary.rejectedCount, 0);
    } finally {
      await close();
    }
  });

  it('matches buildSentenceProvenance and getClaimContradictions identically across large inputs and high-bit metric nouns', () => {
    const evidence: EvidenceRecord[] = [];
    for (let i = 0; i < 60; i += 1) {
      const id = `ev-${i + 1}`;
      const isRevenue = i % 2 === 0;
      const metric = isRevenue ? 'revenue' : 'supply';
      const val = 20 + (i % 6) * 15;
      const dir = i % 3 === 0 ? 'increased' : 'reduced';
      evidence.push(
        makeEvidence({
          id,
          title: `Market Study ${i + 1} on regional ${metric} dynamics`,
          rawSnippet: `Regional battery ${metric} ${dir} by ${val}% across pilot facilities in cohort ${i % 5}.`,
          epistemicTier: 1,
        }),
      );
    }

    const mdLines = ['# Scaling Equivalence Test', '## 01. Market Dynamics'];
    for (let s = 0; s < 40; s += 1) {
      const metric = s % 2 === 0 ? 'revenue' : 'supply';
      const ev1 = `ev-${(s % 60) + 1}`;
      const ev2 = `ev-${((s + 1) % 60) + 1}`;
      mdLines.push(
        `Regional battery ${metric} increased by ${25 + (s % 4) * 10}% across pilot facilities in cohort ${s % 5} [${ev1}, ${ev2}].`,
      );
    }
    mdLines.push('The following section summarizes non-factual narrative framing.');

    const base = makeFixtureSession();
    const largeSession: CouncilSession = {
      ...base,
      id: 'council-large-equiv',
      evidence,
      citations: [
        {
          id: 'chk-fuzzy-1',
          sectionSlug: '01-market-dynamics',
          claimText:
            'Regional battery revenue increased by 25% across pilot facilities in cohort 0 [ev-1, ev-2].',
          evidenceId: 'ev-1',
          verdict: 'verified',
          granularVerdict: 'supported',
          auditor: 'auditor-1',
          auditorNote: 'Confirmed via fuzzy match.',
          checkedAt: '2026-12-20T01:00:00.000Z',
        },
      ],
      report: {
        ...base.report,
        markdown: mdLines.join('\n\n'),
      },
    };

    const fullProv = buildSentenceProvenance(largeSession, { reviews: [] });
    assert.equal(fullProv.sentences.length, 40);
    assert.ok(
      fullProv.sentences.some(
        (s) =>
          s.hasDisagreement &&
          s.contradictingEvidence.some(
            (c) => c.reason.includes('revenue') || c.reason.includes('supply'),
          ),
      ),
      'High-bit metric nouns (supply/revenue) must trigger conflict detection',
    );

    // Every sampled claim must match buildSentenceProvenance 100% identically via getClaimContradictions
    for (const idx of [0, 7, 19, 39]) {
      const expected = fullProv.sentences[idx];
      const single = getClaimContradictions(largeSession, expected.claimId, { reviews: [] });
      assert.ok(single);
      assert.equal(single.claimId, expected.claimId);
      assert.equal(single.sentenceText, expected.sentenceText);
      assert.equal(single.hasDisagreement, expected.hasDisagreement);
      assert.equal(single.disagreementSummary, expected.disagreementSummary);
      assert.deepEqual(single.contradictingEvidence, expected.contradictingEvidence);
      assert.deepEqual(single.sources, expected.sources);
    }

    // Non-factual sentence without review returns null; with review returns record
    const allExtracted = extractReportSentences(largeSession.report.markdown);
    const nonFactual = allExtracted.find((s) => !s.isFactual);
    assert.ok(nonFactual);
    assert.equal(getClaimContradictions(largeSession, nonFactual.claimId, { reviews: [] }), null);
    const reviewedNonFactual = getClaimContradictions(largeSession, nonFactual.claimId, {
      reviews: [
        {
          id: 'rev-nonfactual-1',
          councilId: largeSession.id,
          claimId: nonFactual.claimId,
          sentenceHash: nonFactual.sentenceHash,
          sentenceText: nonFactual.sentenceText,
          decision: 'approved',
          note: 'keep',
          reviewer: 'local-user',
          evidenceIds: [],
          createdAt: '2026-12-20T01:00:00.000Z',
          updatedAt: '2026-12-20T01:00:00.000Z',
        },
      ],
    });
    assert.ok(reviewedNonFactual);
    assert.equal(reviewedNonFactual.claimId, nonFactual.claimId);
  });
});
