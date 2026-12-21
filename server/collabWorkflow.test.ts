import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import express from 'express';
import {
  closeChatsDb,
  createReportComment,
  deleteCouncilSessionFromDb,
  deleteReportComment,
  getChatsDb,
  listReportComments,
  loadCouncilSessionFromDb,
  saveCouncilSessionToDb,
  threadReportComments,
  updateReportComment,
  upsertClaimReview,
} from './chatsDb';
import {
  closeRevisionsDb,
  compareRevisions,
  getRevisionsDb,
  labelRevisionSnapshot,
  listReportRevisions,
  saveReportRevisionSnapshot,
  setRevisionsDbPathForTests,
} from './revisionsDb';
import {
  closeDiscoveryAuditDb,
  setDiscoveryAuditDbPathForTests,
} from './discoveryAuditLog';
import { captureResearchProtocol } from './engine/researchProtocol';
import { createCollabRouter } from './routes/collabRoutes';
import { createExportRouter } from './routes/exportRoutes';
import { setWorkspacesRootForTests } from './workspaceStore';
import { computeLineDiff, computeWordDiff } from '../src/council/diffEngine';
import {
  exportShareableReportHtml,
  renderMarkdownToSafeHtml,
} from '../src/council/scholarlyExport';
import type { CouncilSession } from '../src/council/types';

function createTempEnv(prefix: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const wsDir = path.join(dir, 'workspaces');
  fs.mkdirSync(wsDir, { recursive: true });
  setWorkspacesRootForTests(wsDir);
  setRevisionsDbPathForTests(path.join(wsDir, 'revisions.db'));
  setDiscoveryAuditDbPathForTests(path.join(wsDir, 'discovery-audit.db'));

  return {
    dir,
    wsDir,
    cleanup() {
      closeChatsDb();
      closeRevisionsDb();
      closeDiscoveryAuditDb();
      setWorkspacesRootForTests(null);
      setRevisionsDbPathForTests(null);
      setDiscoveryAuditDbPathForTests(null);
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function makeFixtureSession(id: string, markdown?: string): CouncilSession {
  const now = new Date().toISOString();
  return {
    id,
    title: 'Solid-State Battery Efficiency Review',
    researchBrief: 'Compare solid-state lithium battery efficiency metrics across peer-reviewed trials.',
    status: 'idle',
    defaultModel: 'openai:gpt-4o-mini',
    defaultThinkingLevel: 'HIGH',
    researchMode: 'deep',
    createdAt: now,
    updatedAt: now,
    orchestrationStage: 'complete',
    members: [],
    channels: [],
    sections: [],
    chatMessages: [],
    liveActivities: [],
    prefs: [],
    view: {
      headline: 'Solid-State Battery Efficiency Review',
      summary: 'Test fixture summary.',
      keyFindings: [],
      openQuestions: [],
      timeline: [],
      updatedAt: now,
    },
    evidence: [
      {
        id: 'ev-1',
        provider: 'openalex',
        query: 'solid state battery efficiency',
        title: 'Sulfide Electrolyte Cycling Study',
        url: 'https://doi.org/10.1038/s41560-024-00001-x',
        doi: '10.1038/s41560-024-00001-x',
        authors: ['Ada Lovelace', 'Grace Hopper'],
        publicationYear: 2024,
        venue: 'Nature Energy',
        epistemicTier: 1,
        snippet: 'Cells retained 92% capacity after 1,000 cycles at 25C.',
        rawSnippet: 'Cells retained 92% capacity after 1,000 cycles at 25C.',
        retrievedAt: now,
        retrievedBy: 'scout-1',
      },
      {
        id: 'ev-2',
        provider: 'crossref',
        query: 'solid state battery degradation',
        title: 'High-Rate Degradation Mechanisms',
        url: 'https://example.org/degradation',
        authors: ['Alan Turing'],
        publicationYear: 2023,
        venue: 'Journal of Electrochemistry',
        epistemicTier: 2,
        snippet: 'At 4C cycling rates, capacity dropped to 74% after 500 cycles.',
        rawSnippet: 'At 4C cycling rates, capacity dropped to 74% after 500 cycles.',
        retrievedAt: now,
        retrievedBy: 'scout-2',
      },
    ],
    citations: [
      {
        id: 'chk-1',
        sectionSlug: 'results',
        claimText: 'Sulfide cells retained 92% capacity after 1,000 cycles [ev-1].',
        evidenceId: 'ev-1',
        verdict: 'verified',
        auditor: 'auditor-1',
        auditorModel: 'anthropic:claude-3-5-sonnet',
        producingModel: 'openai:gpt-4o-mini',
        confidence: 0.94,
        auditorNote: 'Exact match with Table 2.',
        checkedAt: now,
      },
      {
        id: 'chk-2',
        sectionSlug: 'results',
        claimText: 'Sulfide cells retained 92% capacity after 1,000 cycles [ev-1].',
        evidenceId: 'ev-2',
        verdict: 'contradicted',
        auditor: 'auditor-1',
        auditorNote: 'High-rate 4C test reports 74% retention.',
        checkedAt: now,
      },
    ],
    report: {
      title: 'Solid-State Battery Efficiency Review',
      markdown:
        markdown ??
        [
          '# Solid-State Battery Efficiency Review',
          '',
          '## Key Findings',
          '',
          'Sulfide cells retained 92% capacity after 1,000 cycles [ev-1].',
          'High-rate cycling caused measurable fade [ev-2].',
          '',
          '## Conclusion',
          '',
          'Thermal management remains essential for commercial rollout.',
        ].join('\n'),
      revision: 1,
      wordCount: 35,
      updatedAt: now,
      editedByUser: false,
    },
    board: [],
    artifacts: [],
    monitor: {
      cronActive: false,
      dormant: true,
      intervalMinutes: 60,
      lastCheckAt: null,
      nextCheckAt: null,
      checkCount: 0,
      consecutiveNoChange: 0,
    },
    providerPolicy: {
      mode: 'auto',
    },
  } as unknown as CouncilSession;
}

describe('WS10: diffEngine (Myers/patience + 70k-line safety)', () => {
  it('computes accurate line diffs, hunks, section summaries, and word diffs', () => {
    const a = '# Intro\nAlpha line\nBeta old line\n\n## Methods\nUnchanged method.';
    const b = '# Intro\nAlpha line\nBeta new line\nGamma added line\n\n## Methods\nUnchanged method.';
    const diff = computeLineDiff(a, b);
    assert.equal(diff.removedLines, 1);
    assert.equal(diff.addedLines, 2);
    assert.ok(diff.hunks.length >= 1);
    const introSection = diff.sectionChanges.find((s) => s.heading === 'Intro');
    assert.equal(introSection?.status, 'modified');
    const methodsSection = diff.sectionChanges.find((s) => s.heading === 'Methods');
    assert.equal(methodsSection?.status, 'unchanged');

    const words = computeWordDiff('retained 90% capacity', 'retained 92% capacity');
    assert.ok(words.some((w) => w.type === 'remove' && w.text.includes('90%')));
    assert.ok(words.some((w) => w.type === 'add' && w.text.includes('92%')));
  });

  it('diffs 70,000-line documents without Uint16Array overflow or fallback blowup', () => {
    const total = 70_000;
    const baseLines = Array.from({ length: total }, (_, i) => `Line ${i + 1}: stable record payload`);
    const nextLines = [...baseLines];
    nextLines[12_345] = 'Line 12346: UPDATED metric value';
    nextLines[68_000] = 'Line 68001: SECOND updated value';

    const diff = computeLineDiff(baseLines.join('\n'), nextLines.join('\n'));
    assert.equal(diff.removedLines, 2);
    assert.equal(diff.addedLines, 2);
    assert.equal(diff.unchangedLines, total - 2);
    assert.ok(diff.hunks.length === 2);
    assert.ok(diff.lines.some((l) => l.oldLineNo === 68_001 && l.type === 'remove'));
    assert.ok(diff.lines.some((l) => l.newLineNo === 68_001 && l.type === 'add'));
  });
});

describe('WS10: chats.db v7 report_comments CRUD & cascade cleanup', () => {
  it('supports create/list/thread/update/delete and cascades on parent and session delete', () => {
    const env = createTempEnv('council-ws10-db-');
    try {
      const session = makeFixtureSession('ws10-db-1');
      saveCouncilSessionToDb(session);

      const root = createReportComment({
        councilId: session.id,
        sectionId: 'key-findings',
        anchorText: 'retained 92% capacity',
        kind: 'suggestion',
        body: 'Clarify measurement temperature.',
        suggestedText: 'retained 92% capacity at 25C',
        authorName: 'Dr. Ada',
      });
      const reply = createReportComment({
        councilId: session.id,
        parentId: root.id,
        kind: 'comment',
        body: 'Agreed, matches Table 2.',
        authorName: 'Reviewer B',
      });
      const otherSection = createReportComment({
        councilId: session.id,
        sectionId: 'conclusion',
        kind: 'comment',
        body: 'Add scalability caveat.',
        status: 'resolved',
      });

      assert.equal(listReportComments(session.id).length, 3);
      assert.equal(listReportComments(session.id, { status: 'open' }).length, 2);
      assert.equal(listReportComments(session.id, { status: 'resolved' }).length, 1);
      assert.equal(listReportComments(session.id, { sectionId: 'key-findings' }).length, 2);

      const threads = threadReportComments(listReportComments(session.id));
      assert.equal(threads.length, 2);
      const rootThread = threads.find((t) => t.id === root.id)!;
      assert.equal(rootThread.replies?.length, 1);
      assert.equal(rootThread.replies?.[0].id, reply.id);

      const updated = updateReportComment(session.id, otherSection.id, {
        body: 'Add thermal scalability caveat.',
        status: 'open',
      });
      assert.equal(updated?.status, 'open');
      assert.equal(updated?.resolvedAt, null);
      assert.equal(updated?.body, 'Add thermal scalability caveat.');

      // Deleting parent cascades reply
      assert.equal(deleteReportComment(session.id, root.id), true);
      assert.equal(listReportComments(session.id).length, 1);

      // Deleting council session cascades remaining comments
      assert.equal(deleteCouncilSessionFromDb(session.id), true);
      const remaining = getChatsDb()
        .prepare('SELECT COUNT(*) AS cnt FROM report_comments WHERE council_id = ?')
        .get(session.id) as { cnt: number };
      assert.equal(remaining.cnt, 0);
    } finally {
      env.cleanup();
    }
  });
});

describe('WS10: revisions.db v1 labelRevisionSnapshot & compareRevisions', () => {
  it('initializes at user_version 1, renames labels, and diffs two revisions by number or id', () => {
    const env = createTempEnv('council-ws10-rev-');
    try {
      const db = getRevisionsDb();
      const uv = db.prepare('PRAGMA user_version').get() as { user_version: number };
      assert.equal(uv.user_version, 1);

      const r1 = saveReportRevisionSnapshot({
        councilId: 'rev-c1',
        revision: 1,
        markdown: '# Title\n\nOriginal paragraph.',
        label: 'Draft 1',
      });
      const r2 = saveReportRevisionSnapshot({
        councilId: 'rev-c1',
        revision: 2,
        markdown: '# Title\n\nRevised paragraph.\nNew finding added.',
        label: 'Draft 2',
      });

      const relabeled = labelRevisionSnapshot('rev-c1', 1, 'Baseline Frozen');
      assert.equal(relabeled?.id, r1.id);
      assert.equal(relabeled?.label, 'Baseline Frozen');

      const relabeledById = labelRevisionSnapshot('rev-c1', r2.id, 'Post-Review');
      assert.equal(relabeledById?.label, 'Post-Review');

      const cmp = compareRevisions('rev-c1', 1, r2.id);
      assert.ok(cmp);
      assert.equal(cmp.fromMeta.label, 'Baseline Frozen');
      assert.equal(cmp.toMeta.label, 'Post-Review');
      assert.equal(cmp.removedLines, 1);
      assert.equal(cmp.addedLines, 2);
      assert.ok(cmp.hunks.length >= 1);
    } finally {
      env.cleanup();
    }
  });
});

describe('WS10: HTTP Collaboration Routes & Self-Contained Share-HTML Export', () => {
  it('handles full comment/suggestion accept workflow, named snapshots, compare, and XSS-safe share-html', async () => {
    const env = createTempEnv('council-ws10-http-');
    const session = makeFixtureSession('ws10-http-1');
    saveCouncilSessionToDb(session);

    // Seed WS9 claim review + WS11 research protocol
    upsertClaimReview({
      councilId: session.id,
      claimId: 'clm-test',
      sentenceHash: 'hash-1',
      sentenceText: 'Sulfide cells retained 92% capacity after 1,000 cycles [ev-1].',
      decision: 'approved',
      note: 'Verified against primary figure.',
      reviewer: 'Lead Reviewer',
      evidenceIds: ['ev-1'],
    });
    captureResearchProtocol(session, {
      title: 'Battery Systematic Protocol',
      databases: ['openalex', 'crossref'],
      searchStrings: ['solid state battery efficiency'],
      inclusionCriteria: ['Peer-reviewed studies 2020-2025'],
      exclusionCriteria: ['Unverified press releases'],
    });

    const app = express();
    app.use(express.json());
    app.use(createCollabRouter());
    app.use(createExportRouter());

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    const base = `http://127.0.0.1:${addr.port}`;

    try {
      // Save initial named snapshot
      const snap1Res = await fetch(`${base}/api/councils/${session.id}/revisions/snapshot`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ label: 'Initial Draft', note: 'Before peer edits' }),
      });
      assert.equal(snap1Res.status, 201);
      const snap1Json = (await snap1Res.json()) as { snapshot: { id: string; label: string } };
      assert.equal(snap1Json.snapshot.label, 'Initial Draft');

      // Create an unmatchable suggestion -> accepting must return 409 and NOT mutate markdown
      const badSugRes = await fetch(`${base}/api/councils/${session.id}/comments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: 'suggestion',
          anchorText: 'text that does not exist anywhere',
          body: 'Stale edit',
          suggestedText: 'replacement',
        }),
      });
      assert.equal(badSugRes.status, 201);
      const badSug = (await badSugRes.json()) as { comment: { id: string } };

      const badAccept = await fetch(
        `${base}/api/councils/${session.id}/comments/${badSug.comment.id}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'accept' }),
        },
      );
      assert.equal(badAccept.status, 409);

      // Create a valid suggestion + accept it -> mutates report markdown, saves snapshot, marks accepted
      const goodSugRes = await fetch(`${base}/api/councils/${session.id}/comments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: 'suggestion',
          sectionId: 'key-findings',
          anchorText: 'retained 92% capacity after 1,000 cycles',
          body: 'Specify ambient testing temperature.',
          suggestedText: 'retained 92% capacity after 1,000 cycles at 25°C',
          authorName: 'Dr. Grace',
        }),
      });
      assert.equal(goodSugRes.status, 201);
      const goodSug = (await goodSugRes.json()) as { comment: { id: string } };

      const acceptRes = await fetch(
        `${base}/api/councils/${session.id}/comments/${goodSug.comment.id}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: 'accepted' }),
        },
      );
      assert.equal(acceptRes.status, 200);
      const acceptJson = (await acceptRes.json()) as {
        applied: boolean;
        comment: { status: string; resolvedAt: string | null };
        session: CouncilSession;
        snapshot: { id: string; revision: number };
      };
      assert.equal(acceptJson.applied, true);
      assert.equal(acceptJson.comment.status, 'accepted');
      assert.ok(acceptJson.comment.resolvedAt);
      assert.ok(acceptJson.session.report.markdown.includes('at 25°C'));

      // Verify persisted in chats.db AND snapshot recorded in revisions.db
      const reloaded = loadCouncilSessionFromDb(session.id);
      assert.ok(reloaded?.report.markdown.includes('at 25°C'));
      const revs = listReportRevisions(session.id);
      assert.ok(revs.length >= 2);

      // Rename snapshot via PATCH
      const renameRes = await fetch(
        `${base}/api/councils/${session.id}/revisions/${encodeURIComponent(snap1Json.snapshot.id)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ label: 'Pre-Suggestion Baseline' }),
        },
      );
      assert.equal(renameRes.status, 200);

      // Compare two revisions via GET
      const cmpRes = await fetch(
        `${base}/api/councils/${session.id}/revisions/compare?from=${encodeURIComponent(snap1Json.snapshot.id)}&to=${encodeURIComponent(acceptJson.snapshot.id)}`,
      );
      assert.equal(cmpRes.status, 200);
      const cmpJson = (await cmpRes.json()) as {
        fromMeta: { label: string };
        addedLines: number;
        removedLines: number;
      };
      assert.equal(cmpJson.fromMeta.label, 'Pre-Suggestion Baseline');
      assert.equal(cmpJson.addedLines, 1);
      assert.equal(cmpJson.removedLines, 1);

      // Add an adversarial XSS comment to verify share-HTML escaping
      await fetch(`${base}/api/councils/${session.id}/comments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: 'comment',
          body: 'XSS probe <script>alert(1)</script> <img src=x onerror=alert(2)>',
          authorName: '<b>Evil</b>',
        }),
      });

      // Download share-html WITHOUT comments first
      const shareNoCmt = await fetch(`${base}/api/councils/${session.id}/export/share-html`);
      assert.equal(shareNoCmt.status, 200);
      assert.ok((shareNoCmt.headers.get('content-disposition') ?? '').startsWith('attachment;'));
      const htmlNoCmt = await shareNoCmt.text();
      assert.ok(htmlNoCmt.includes('Content-Security-Policy'));
      assert.ok(htmlNoCmt.includes('Claim-Level Provenance &amp; Trust Summary'));
      assert.ok(htmlNoCmt.includes('Evidence Ledger'));
      assert.ok(htmlNoCmt.includes('Research Protocol &amp; Reproducibility Appendix'));
      assert.ok(htmlNoCmt.includes('href="#evidence-ev-1"'));
      assert.ok(htmlNoCmt.includes('@media print'));
      assert.equal(htmlNoCmt.includes('Review Comments &amp; Suggestions Appendix'), false);
      // Zero external CDN script/font/stylesheet links
      assert.equal(/<script[^>]+src=/i.test(htmlNoCmt), false);
      assert.equal(/<link[^>]+href=/i.test(htmlNoCmt), false);

      // Fetch share-html WITH comments & print mode
      const sharePrint = await fetch(
        `${base}/api/councils/${session.id}/export/share-html?includeComments=1&print=1`,
      );
      assert.equal(sharePrint.status, 200);
      assert.ok((sharePrint.headers.get('content-disposition') ?? '').startsWith('inline;'));
      const htmlPrint = await sharePrint.text();
      assert.ok(htmlPrint.includes('Review Comments &amp; Suggestions Appendix'));
      assert.ok(htmlPrint.includes('Print / Save as PDF with Provenance'));
      assert.ok(htmlPrint.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
      assert.equal(htmlPrint.includes('<script>alert(1)</script>'), false);
      assert.equal(htmlPrint.includes('<img src=x onerror=alert(2)>'), false);
      assert.equal(htmlPrint.includes('<b>Evil</b>'), false);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      env.cleanup();
    }
  });

  it('escapes adversarial markdown XSS payloads in shareable HTML and blocks javascript: URLs', () => {
    const evilMd = [
      '# Title <script>alert("h1")</script>',
      '',
      'Click [bad](javascript:alert(1)) or [ok](https://example.org/paper) [ev-1].',
      '',
      '<img src="x" onerror="alert(3)" />',
      '',
      '</script><script>alert(4)</script>',
    ].join('\n');

    const rendered = renderMarkdownToSafeHtml(evilMd);
    assert.equal(rendered.includes('<script>'), false);
    assert.equal(rendered.includes('<img '), false);
    assert.equal(rendered.includes('javascript:'), false);
    assert.ok(rendered.includes('href="https://example.org/paper"'));
    assert.ok(rendered.includes('href="#evidence-ev-1"'));

    const session = makeFixtureSession('ws10-xss-1', evilMd);
    const fullHtml = exportShareableReportHtml(session, 'apa', {
      includeComments: true,
      comments: [
        {
          id: 'c-xss',
          councilId: session.id,
          parentId: null,
          sectionId: null,
          anchorText: '</script><script>alert(5)</script>',
          kind: 'suggestion',
          body: '<svg onload=alert(6)>',
          suggestedText: '<iframe src="javascript:alert(7)"></iframe>',
          authorName: 'Attacker',
          status: 'open',
          resolvedAt: null,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ],
    });
    assert.equal(fullHtml.includes('<script>alert('), false);
    assert.equal(fullHtml.includes('<svg onload='), false);
    assert.equal(fullHtml.includes('<iframe '), false);
    assert.ok(fullHtml.includes('&lt;svg onload=alert(6)&gt;'));
  });
});
