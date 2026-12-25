import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';

import {
  PROJECTS_DB_MIGRATIONS,
  getSchemaUserVersion,
  rollbackMigrations,
  runMigrations,
} from '../dbMigrations';
import {
  closeProjectsDb,
  getProjectsDb,
  getProjectsDbPath,
  setProjectsDbPathForTests,
  createProject,
  addProjectChapter,
} from '../projectsDb';
import {
  closeLibraryDb,
  getLibraryFilesDir,
  setLibraryDbPathForTests,
  upsertLibraryDocument,
} from '../libraryDb';
import {
  closeChatsDb,
  getArtifactsDir,
  getChatsDb,
} from '../chatsDb';
import { closeRevisionsDb, setRevisionsDbPathForTests } from '../revisionsDb';
import { closeExtractionQueueStore, setExtractionQueueDbPathForTests } from '../extractionQueue';
import { closeDiscoveryAuditDb, setDiscoveryAuditDbPathForTests } from '../discoveryAuditLog';
import { setWorkspacesRootForTests } from '../workspaceStore';
import { setCostLedgerRootDirForTests } from '../costLedger';
import { setProviderKeyStorePathForTests } from '../providerKeyStore';
import { clearCouncilSessionCache, createCouncilSession } from '../councilEngine';
import {
  checkDraftAgainstLibrary,
  clearQuoteGuardMemoryCache,
  indexLibraryDocumentShingles,
} from './quoteGuardIndex';
import { FeatureRuntime, computeStableHash } from './featureRuntime';
import { runMetaAnalysis } from '../../src/council/metaAnalysisMath';
import type { MetaStudyRecord } from '../../src/council/metaAnalysisTypes';
import {
  EmbargoExportError,
  assertEmbargoExportAllowed,
  checkManuscriptEmbargoGate,
  isRawAudioArtifactPath,
  type EmbargoSegmentInput,
} from '../embargoExportGate';
import {
  createFullBackup,
  isEncryptedBackupBuffer,
  restoreFullBackup,
  stopBackupScheduler,
} from '../backupService';
import { exportProjectBundleZip, importProjectBundle } from '../projectBundle';
import { extractZipArchive } from '../zipArchive';
import {
  buildSystemDiagnostics,
  collectScholarlyFeaturesDiagnostics,
  invalidateDatabaseDiagnosticsCache,
} from '../systemDiagnostics';

interface IsolatedEnv {
  dir: string;
  wsDir: string;
  projectsDbPath: string;
  libraryDbPath: string;
  cleanup: () => void;
}

function createIsolatedEnv(prefix: string): IsolatedEnv {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const wsDir = path.join(dir, 'workspaces');
  const projectsDbPath = path.join(wsDir, 'projects.db');
  const libraryDbPath = path.join(wsDir, 'library.db');
  const revDbPath = path.join(wsDir, 'revisions.db');
  const extDbPath = path.join(wsDir, 'extraction_queue.db');
  const discDbPath = path.join(wsDir, 'discovery-audit.db');
  const keyVaultPath = path.join(wsDir, 'provider_keys.json');

  fs.mkdirSync(wsDir, { recursive: true });

  clearCouncilSessionCache();
  clearQuoteGuardMemoryCache();
  setWorkspacesRootForTests(wsDir);
  setCostLedgerRootDirForTests(wsDir);
  setProjectsDbPathForTests(projectsDbPath);
  setLibraryDbPathForTests(libraryDbPath);
  setRevisionsDbPathForTests(revDbPath);
  setExtractionQueueDbPathForTests(extDbPath);
  setDiscoveryAuditDbPathForTests(discDbPath);
  setProviderKeyStorePathForTests(keyVaultPath);
  invalidateDatabaseDiagnosticsCache();

  return {
    dir,
    wsDir,
    projectsDbPath,
    libraryDbPath,
    cleanup() {
      stopBackupScheduler();
      clearCouncilSessionCache();
      clearQuoteGuardMemoryCache();
      closeProjectsDb();
      closeChatsDb();
      closeLibraryDb();
      closeRevisionsDb();
      closeExtractionQueueStore();
      closeDiscoveryAuditDb();
      setWorkspacesRootForTests(null);
      setCostLedgerRootDirForTests(null);
      setProjectsDbPathForTests(null);
      setLibraryDbPathForTests(null);
      setRevisionsDbPathForTests(null);
      setExtractionQueueDbPathForTests(null);
      setDiscoveryAuditDbPathForTests(null);
      setProviderKeyStorePathForTests(null);
      invalidateDatabaseDiagnosticsCache();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

function listUserTables(db: DatabaseSync): string[] {
  const rows = db
    .prepare(
      `SELECT name FROM sqlite_master
       WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != 'schema_migrations'
       ORDER BY name ASC`,
    )
    .all() as Array<{ name: string }>;
  return rows.map((r) => r.name);
}

describe('Part 13: Twelve-Feature Hardening, Soak, Cache, Embargo & Performance Invariants', () => {
  it('(a) all PROJECTS_DB_MIGRATIONS apply cleanly, are idempotent, and roll back + re-apply cleanly', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'council-mig-soak-'));
    const dbPath = path.join(tmpDir, 'fresh-projects.db');
    const db = new DatabaseSync(dbPath);
    db.exec('PRAGMA foreign_keys = ON;');

    try {
      const latestVersion = PROJECTS_DB_MIGRATIONS[PROJECTS_DB_MIGRATIONS.length - 1].version;
      assert.ok(latestVersion >= 10, `Expected >= 10 migrations, got ${latestVersion}`);

      // 1. Fresh migration run
      const firstRun = runMigrations(db, PROJECTS_DB_MIGRATIONS);
      assert.equal(firstRun.fromVersion, 0);
      assert.equal(firstRun.toVersion, latestVersion);
      assert.equal(firstRun.applied.length, PROJECTS_DB_MIGRATIONS.length);
      assert.equal(getSchemaUserVersion(db), latestVersion);

      const expectedCoreTables = [
        'projects',
        'project_chapters',
        'scholarly_feature_cache',
        'novelty_analyses',
        'disagreement_analyses',
        'tracked_terms',
        'term_source_definitions',
        'draft_audits',
        'draft_audit_items',
        'library_notes',
        'library_shingle_index',
        'library_shingle_meta',
        'project_coherence_runs',
        'roundtrip_imports',
        'roundtrip_items',
        'writing_record_events',
        'meta_analysis_studies',
      ];
      const tablesAfterUp = new Set(listUserTables(db));
      for (const tbl of expectedCoreTables) {
        assert.ok(tablesAfterUp.has(tbl), `Expected table "${tbl}" to exist after migration`);
      }

      // 2. Idempotent re-run on already-migrated DB
      const secondRun = runMigrations(db, PROJECTS_DB_MIGRATIONS);
      assert.equal(secondRun.fromVersion, latestVersion);
      assert.equal(secondRun.toVersion, latestVersion);
      assert.deepEqual(secondRun.applied, []);

      // 3. Full rollback to v0 drops all feature tables cleanly
      const rollback = rollbackMigrations(db, PROJECTS_DB_MIGRATIONS, 0);
      assert.equal(rollback.fromVersion, latestVersion);
      assert.equal(rollback.toVersion, 0);
      assert.equal(rollback.rolledBack.length, PROJECTS_DB_MIGRATIONS.length);
      assert.equal(getSchemaUserVersion(db), 0);
      assert.deepEqual(listUserTables(db), []);

      // 4. Re-apply from v0 back to latest succeeds cleanly
      const reapply = runMigrations(db, PROJECTS_DB_MIGRATIONS);
      assert.equal(reapply.fromVersion, 0);
      assert.equal(reapply.toVersion, latestVersion);
      assert.equal(reapply.applied.length, PROJECTS_DB_MIGRATIONS.length);
      const tablesAfterReapply = new Set(listUserTables(db));
      for (const tbl of expectedCoreTables) {
        assert.ok(tablesAfterReapply.has(tbl), `Expected table "${tbl}" after rollback + re-apply`);
      }
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('(b) Quote Guard scans a 10,000-word draft against indexed library papers in < 250ms (0 LLM tokens)', () => {
    const env = createIsolatedEnv('council-qg-soak-');
    try {
      const targetQuoteVerbatim =
        'Randomized longitudinal cohort assessments across multicenter hospital networks demonstrated that early biomarker stratification significantly reduced thirty-day readmission variance across geriatric patients.';
      const targetBorrowedVerbatim =
        'Structured multidisciplinary discharge reconciliation protocols consistently lowered medication discrepancy rates among polypharmacy recipients during transitional outpatient recovery periods.';

      // Seed 10 realistic library papers (total ~40 chunks) and pre-index shingles
      const docIds: string[] = [];
      for (let d = 0; d < 10; d += 1) {
        const docId = `soak-doc-${d + 1}`;
        docIds.push(docId);
        const chunks = [
          {
            id: `${docId}-c1`,
            pageStart: 1,
            text:
              d === 0
                ? `${targetQuoteVerbatim} Secondary subgroup analyses confirmed comparable adherence across rural clinics.`
                : `Empirical investigation ${d + 1} evaluated decentralized clinical triage workflows using standardized outcome registries and calibrated propensity score weighting across regional networks.`,
          },
          {
            id: `${docId}-c2`,
            pageStart: 4,
            text:
              d === 1
                ? `${targetBorrowedVerbatim} Follow-up audits validated durability at six months post-intervention.`
                : `Methodological replication ${d + 1} examined longitudinal retention rates, stratified attrition diagnostics, and sensitivity analyses across observational healthcare datasets.`,
          },
          {
            id: `${docId}-c3`,
            pageStart: 8,
            text: `Supplementary appendix ${d + 1} details covariance matrices, mixed-effects regression specifications, heteroskedasticity-robust standard errors, and pre-registered subgroup contrasts.`,
          },
        ];

        const fullText = chunks.map((c) => c.text).join('\n\n');
        const sha256 = crypto.createHash('sha256').update(`${docId}:${fullText}`).digest('hex');
        const detail = upsertLibraryDocument({
          id: docId,
          sha256,
          filename: `${docId}.pdf`,
          title: `Clinical Outcomes Study ${d + 1}`,
          authors: [`Author${d + 1}, Jane`],
          year: 2020 + (d % 5),
          kind: 'pdf',
          mimeType: 'application/pdf',
          sizeBytes: Buffer.byteLength(fullText, 'utf8'),
          executiveSummary: 'Soak benchmark paper.',
          keyPoints: [],
          entities: [],
          tags: [],
          status: 'ready',
          pages: chunks.map((c) => ({
            pageNumber: c.pageStart,
            text: c.text,
            wordCount: c.text.split(/\s+/).length,
          })),
          chunks: chunks.map((c, idx) => ({
            id: c.id,
            docId,
            docTitle: `Clinical Outcomes Study ${d + 1}`,
            chunkIndex: idx,
            pageNumber: c.pageStart,
            sectionHeading: `Section ${idx + 1}`,
            text: c.text,
            tokenEstimate: Math.ceil(c.text.split(/\s+/).length * 1.3),
            charStart: 0,
            charEnd: c.text.length,
          })),
          tables: [],
          metrics: [],
          councilId: null,
        });

        const idxRes = indexLibraryDocumentShingles(docId, detail, { force: true });
        assert.equal(idxRes.indexed, true);
        assert.ok(idxRes.shingleCount > 0);
      }

      // Construct a 10,000+ word manuscript containing:
      //  1) An altered direct quote ("significantly reduced" -> "completely eliminated")
      //  2) An unquoted borrowed-wording span verbatim from soak-doc-2
      const fillerVocab = [
        'epistemological', 'synthesis', 'framework', 'qualitative', 'triangulation',
        'phenomenology', 'contextual', 'theoretical', 'interpretive', 'conceptual',
        'governance', 'institutional', 'pedagogical', 'curriculum', 'deliberation',
        'narrative', 'discourse', 'comparative', 'historical', 'archival',
        'methodological', 'analytical', 'structural', 'empirical', 'heuristic',
      ];
      const fillerParagraphs: string[] = [];
      for (let p = 0; p < 200; p += 1) {
        const words: string[] = [];
        for (let w = 0; w < 52; w += 1) {
          words.push(fillerVocab[(p * 7 + w * 3) % fillerVocab.length]);
        }
        fillerParagraphs.push(`Paragraph ${p + 1}: ${words.join(' ')}.`);
      }

      const alteredQuoteSentence =
        'As prior researchers reported, "Randomized longitudinal cohort assessments across multicenter hospital networks demonstrated that early biomarker stratification completely eliminated thirty-day readmission variance across geriatric patients."';
      const unquotedBorrowedParagraph = `In our synthesis, ${targetBorrowedVerbatim} These patterns warrant deeper institutional review.`;

      fillerParagraphs.splice(50, 0, alteredQuoteSentence);
      fillerParagraphs.splice(140, 0, unquotedBorrowedParagraph);
      const tenThousandWordDraft = fillerParagraphs.join('\n\n');

      // Warm up chunk cache once so we measure steady-state scan performance, then measure
      const t0 = performance.now();
      const result = checkDraftAgainstLibrary(tenThousandWordDraft, docIds, {
        skipLazyIndex: true,
        minBorrowedWords: 7,
      });
      const elapsedMs = performance.now() - t0;

      assert.ok(
        result.scannedWordCount >= 10_000,
        `Expected >= 10,000 words scanned, got ${result.scannedWordCount}`,
      );
      assert.ok(
        result.alteredQuotes.length >= 1,
        'Expected Quote Guard to detect the altered direct quote inside the 10k-word manuscript',
      );
      assert.ok(
        result.borrowedSpans.length >= 1,
        'Expected Quote Guard to detect the unquoted borrowed span inside the 10k-word manuscript',
      );
      assert.ok(
        elapsedMs < 250,
        `Expected 10,000-word Quote Guard scan < 250ms, took ${elapsedMs.toFixed(1)}ms`,
      );
    } finally {
      env.cleanup();
    }
  });

  it('(c) Meta-Analysis deterministic math matches exact textbook benchmarks within 1e-4 & enforces human confirmation gate', () => {
    // Textbook 4-study inverse-variance / DerSimonian-Laird dataset (exact closed-form reference):
    // Study 1: y = 0.50, se = 0.20 (v = 0.04, w = 25.00)
    // Study 2: y = 0.20, se = 0.25 (v = 0.0625, w = 16.00)
    // Study 3: y = 0.80, se = 0.15 (v = 0.0225, w = 44.444444...)
    // Study 4: y = 0.10, se = 0.30 (v = 0.09, w = 11.111111...)
    // Plus 1 UNCONFIRMED outlier study (y = 9.50, se = 0.05) that MUST be ignored!
    const studies: MetaStudyRecord[] = [
      {
        id: 'st-1',
        sessionId: 'sess-ma',
        analysisName: 'Primary',
        effectMetric: 'precomputed',
        docId: 'doc-1',
        studyLabel: 'Alpha 2021',
        year: 2021,
        rawInputs: { effect: 0.5, se: 0.2, scale: 'linear' },
        pdfPage: 3,
        pdfBbox: { x: 0.1, y: 0.2, w: 0.2, h: 0.05 },
        sourceTableCellText: '0.50 (SE 0.20)',
        confirmed: true,
        confirmedAt: 1_700_000_000_000,
        excludedReason: null,
      },
      {
        id: 'st-2',
        sessionId: 'sess-ma',
        analysisName: 'Primary',
        effectMetric: 'precomputed',
        docId: 'doc-2',
        studyLabel: 'Beta 2022',
        year: 2022,
        rawInputs: { effect: 0.2, se: 0.25, scale: 'linear' },
        pdfPage: 5,
        pdfBbox: null,
        sourceTableCellText: '0.20 (SE 0.25)',
        confirmed: true,
        confirmedAt: 1_700_000_000_000,
        excludedReason: null,
      },
      {
        id: 'st-3',
        sessionId: 'sess-ma',
        analysisName: 'Primary',
        effectMetric: 'precomputed',
        docId: 'doc-3',
        studyLabel: 'Gamma 2023',
        year: 2023,
        rawInputs: { effect: 0.8, se: 0.15, scale: 'linear' },
        pdfPage: 7,
        pdfBbox: null,
        sourceTableCellText: '0.80 (SE 0.15)',
        confirmed: true,
        confirmedAt: 1_700_000_000_000,
        excludedReason: null,
      },
      {
        id: 'st-4',
        sessionId: 'sess-ma',
        analysisName: 'Primary',
        effectMetric: 'precomputed',
        docId: 'doc-4',
        studyLabel: 'Delta 2024',
        year: 2024,
        rawInputs: { effect: 0.1, se: 0.3, scale: 'linear' },
        pdfPage: 2,
        pdfBbox: null,
        sourceTableCellText: '0.10 (SE 0.30)',
        confirmed: true,
        confirmedAt: 1_700_000_000_000,
        excludedReason: null,
      },
      {
        id: 'st-unconfirmed',
        sessionId: 'sess-ma',
        analysisName: 'Primary',
        effectMetric: 'precomputed',
        docId: 'doc-5',
        studyLabel: 'Unconfirmed Outlier 2025',
        year: 2025,
        rawInputs: { effect: 9.5, se: 0.05, scale: 'linear' },
        pdfPage: 1,
        pdfBbox: null,
        sourceTableCellText: '9.50 (SE 0.05)',
        confirmed: false,
        confirmedAt: null,
        excludedReason: null,
      },
    ];

    // Closed-form exact textbook expectations for the 4 confirmed studies:
    const ys = [0.5, 0.2, 0.8, 0.1];
    const vs = [0.04, 0.0625, 0.0225, 0.09];
    const ws = vs.map((v) => 1 / v);
    const sumW = ws.reduce((a, b) => a + b, 0);
    const sumW2 = ws.reduce((a, w) => a + w * w, 0);
    const fixedEffect = ws.reduce((a, w, i) => a + w * ys[i], 0) / sumW;
    const fixedSe = Math.sqrt(1 / sumW);
    const Q = ws.reduce((a, w, i) => a + w * (ys[i] - fixedEffect) ** 2, 0);
    const df = ys.length - 1;
    const C = sumW - sumW2 / sumW;
    const tau2 = Math.max(0, (Q - df) / C);
    const i2 = Q > df ? ((Q - df) / Q) * 100 : 0;
    const wr = vs.map((v) => 1 / (v + tau2));
    const sumWr = wr.reduce((a, b) => a + b, 0);
    const randomEffect = wr.reduce((a, w, i) => a + w * ys[i], 0) / sumWr;
    const randomSe = Math.sqrt(1 / sumWr);

    const out = runMetaAnalysis(studies, 'precomputed');

    // Confirmation gate checks
    assert.equal(out.totalStudies, 5);
    assert.equal(out.confirmedCount, 4);
    assert.equal(out.pendingCount, 1);
    assert.equal(out.includedStudiesCount, 4);
    const unconfirmedComputed = out.studies.find((s) => s.studyId === 'st-unconfirmed');
    assert.ok(unconfirmedComputed);
    assert.equal(unconfirmedComputed.includedInPool, false);
    assert.equal(unconfirmedComputed.fixedWeightPct, 0);
    assert.equal(unconfirmedComputed.randomWeightPct, 0);

    // Textbook math accuracy within 1e-4
    assert.ok(out.fixed && out.random && out.heterogeneity);
    assert.ok(Math.abs(out.fixed.effect - fixedEffect) < 1e-4, `Fixed effect mismatch: ${out.fixed.effect} vs ${fixedEffect}`);
    assert.ok(Math.abs(out.fixed.se - fixedSe) < 1e-4, `Fixed SE mismatch: ${out.fixed.se} vs ${fixedSe}`);
    assert.ok(Math.abs(out.random.effect - randomEffect) < 1e-4, `Random effect mismatch: ${out.random.effect} vs ${randomEffect}`);
    assert.ok(Math.abs(out.random.se - randomSe) < 1e-4, `Random SE mismatch: ${out.random.se} vs ${randomSe}`);
    assert.ok(Math.abs(out.heterogeneity.q - Q) < 1e-4, `Q mismatch: ${out.heterogeneity.q} vs ${Q}`);
    assert.ok(Math.abs(out.heterogeneity.tauSquared - tau2) < 1e-4, `tauSquared mismatch: ${out.heterogeneity.tauSquared} vs ${tau2}`);
    assert.ok(Math.abs(out.heterogeneity.iSquared - i2) < 1e-4, `iSquared mismatch: ${out.heterogeneity.iSquared} vs ${i2}`);

    const totalFixedW = out.studies.reduce((acc, s) => acc + s.fixedWeightPct, 0);
    const totalRandomW = out.studies.reduce((acc, s) => acc + s.randomWeightPct, 0);
    assert.ok(Math.abs(totalFixedW - 100) < 1e-2, `Fixed weights sum to ${totalFixedW}`);
    assert.ok(Math.abs(totalRandomW - 100) < 1e-2, `Random weights sum to ${totalRandomW}`);
  });

  it('(d) Embargo Export Gate blocks leaked off_record/embargoed quotes & strips raw interview audio from unencrypted backups and bundles', async () => {
    // 1. Unit checks on deterministic Embargo Export Gate
    const segments: EmbargoSegmentInput[] = [
      {
        id: 'seg-off',
        classification: 'off_record',
        text: 'The deputy minister privately confirmed that the coastal audit was suppressed before the November election.',
        speaker: 'Confidential Source A',
      },
      {
        id: 'seg-embargo-active',
        classification: 'embargoed',
        text: 'Preliminary phase-three mortality figures show a forty-two percent reduction across high-risk wards.',
        embargoUntil: '2099-01-01T00:00:00Z',
      },
      {
        id: 'seg-embargo-expired',
        classification: 'embargoed',
        text: 'Archived municipal budget allocations for fiscal year nineteen ninety-eight.',
        embargoUntil: '2020-01-01T00:00:00Z',
      },
      {
        id: 'seg-on',
        classification: 'on_record',
        text: 'Public agency spokespersons released the annual compliance ledger on Tuesday morning.',
      },
    ];

    // Safe manuscript with only on_record + expired embargo quotes -> ALLOWED
    const safeCheck = checkManuscriptEmbargoGate(
      'Public agency spokespersons released the annual compliance ledger on Tuesday morning. Archived municipal budget allocations for fiscal year nineteen ninety-eight.',
      segments,
      { nowMs: Date.parse('2026-06-01T00:00:00Z') },
    );
    assert.equal(safeCheck.allowed, true);
    assert.equal(safeCheck.violations.length, 0);

    // Leaked 7-word excerpt from off_record segment -> BLOCKED
    assert.throws(
      () =>
        assertEmbargoExportAllowed(
          'In background reporting, the coastal audit was suppressed before the November election by senior staff.',
          segments,
          { nowMs: Date.parse('2026-06-01T00:00:00Z') },
        ),
      (err: unknown) => err instanceof EmbargoExportError && err.violations.length >= 1,
    );

    // Leaked active embargo quote -> BLOCKED
    const embargoCheck = checkManuscriptEmbargoGate(
      'Early notes indicate preliminary phase-three mortality figures show a forty-two percent reduction.',
      segments,
      { nowMs: Date.parse('2026-06-01T00:00:00Z') },
    );
    assert.equal(embargoCheck.allowed, false);
    assert.equal(embargoCheck.violations[0].classification, 'embargoed');

    // Raw audio path detection
    assert.equal(isRawAudioArtifactPath('interviews/audio/source-1.wav'), true);
    assert.equal(isRawAudioArtifactPath('library/files/interview.mp3'), true);
    assert.equal(isRawAudioArtifactPath('recordings/memo.m4a'), true);
    assert.equal(isRawAudioArtifactPath('reports/manuscript.pdf'), false);

    // 2. Full Backup & Project Bundle integration with projects.db + raw audio exclusion + off_record scrubbing
    const env = createIsolatedEnv('council-embargo-backup-');
    try {
      const session = createCouncilSession({
        title: 'Coastal Governance Investigation',
        researchBrief: 'Examine municipal coastal audit compliance and public records.',
        skipPresetWorkers: true,
      });
      session.report.title = 'Coastal Governance Findings';
      session.report.markdown =
        '# Coastal Governance Findings\n\nPublic agency spokespersons released the annual compliance ledger on Tuesday morning.';

      // Seed projects.db with scholarly rows + an [OFF_RECORD] library note
      const proj = createProject({ title: 'Investigative Monograph', kind: 'investigation' });
      addProjectChapter(proj.id, {
        sessionId: session.id,
        title: 'Chapter 1: Public Record',
        wordCount: 450,
      });
      const pdb = getProjectsDb();
      const now = Date.now();
      pdb.prepare(
        `INSERT INTO tracked_terms (id, session_id, term, canonical_definition, canonical_measure, locked_source_doc_id, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      ).run('term-1', session.id, 'resilience', 'Adaptive institutional capacity', 'Composite Index', null, now);
      pdb.prepare(
        `INSERT INTO library_notes (id, session_id, doc_id, page, tag, text, source_verbatim, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run('note-public', session.id, 'doc-pub', 2, 'quote', 'On-record municipal statement', 'Public statement verbatim', now);
      pdb.prepare(
        `INSERT INTO library_notes (id, session_id, doc_id, page, tag, text, source_verbatim, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        'note-offrec',
        session.id,
        'doc-secret',
        1,
        'quote',
        '[OFF_RECORD] Confidential source revealed internal suppression memo.',
        'Confidential source revealed internal suppression memo.',
        now,
      );
      pdb.prepare(
        `INSERT INTO meta_analysis_studies
         (id, session_id, analysis_name, effect_metric, doc_id, study_label, year, raw_inputs_json, pdf_page, pdf_bbox_json, source_table_cell_text, confirmed, confirmed_at, excluded_reason)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        'ma-1',
        session.id,
        'Coastal Outcomes',
        'precomputed',
        null,
        'Coast 2024',
        2024,
        JSON.stringify({ effect: 0.42, se: 0.12, scale: 'linear' }),
        4,
        null,
        '0.42 (0.12)',
        1,
        now,
        null,
      );

      // Place a raw interview audio file in artifacts & library files
      const artifactsAudioDir = path.join(getArtifactsDir(), 'interviews', 'audio');
      fs.mkdirSync(artifactsAudioDir, { recursive: true });
      fs.writeFileSync(path.join(artifactsAudioDir, 'whistleblower-01.wav'), Buffer.from('RIFF-MOCK-WAV-DATA'));
      const libFilesDir = getLibraryFilesDir();
      fs.mkdirSync(libFilesDir, { recursive: true });
      fs.writeFileSync(path.join(libFilesDir, 'field-interview.mp3'), Buffer.from('ID3-MOCK-MP3-DATA'));
      fs.writeFileSync(path.join(libFilesDir, 'public-report.pdf'), Buffer.from('%PDF-1.4 public'));

      // (i) Requesting includeSensitiveAudio WITHOUT passphrase MUST fail
      assert.throws(
        () => createFullBackup({ includeSensitiveAudio: true }),
        /passphrase/i,
      );

      // (ii) Unencrypted backup MUST include projects.db, strip raw audio, and scrub [OFF_RECORD] rows
      const unencrypted = createFullBackup({});
      const unencryptedBuf = fs.readFileSync(unencrypted.run.archivePath);
      assert.equal(isEncryptedBackupBuffer(unencryptedBuf), false);
      assert.ok(unencrypted.manifest.includedFeatureTables?.includes('tracked_terms'));
      assert.ok(unencrypted.manifest.includedFeatureTables?.includes('meta_analysis_studies'));
      assert.ok(
        (unencrypted.manifest.excludedSensitiveArtifacts?.length ?? 0) >= 2,
        'Expected raw audio files to be listed in excludedSensitiveArtifacts',
      );
      const zipEntries = extractZipArchive(unencryptedBuf);
      assert.ok(zipEntries.has('db/projects.db'), 'Backup ZIP must include db/projects.db');
      assert.equal(zipEntries.has('artifacts/interviews/audio/whistleblower-01.wav'), false);
      assert.equal(zipEntries.has('library/files/field-interview.mp3'), false);
      assert.equal(zipEntries.has('library/files/public-report.pdf'), true);

      // Verify staged db/projects.db inside unencrypted backup has NO [OFF_RECORD] rows while live DB still has it
      const inspectDbPath = path.join(env.dir, 'staged-projects-check.db');
      fs.writeFileSync(inspectDbPath, zipEntries.get('db/projects.db')!);
      const stagedDb = new DatabaseSync(inspectDbPath);
      try {
        const notesInBackup = stagedDb
          .prepare('SELECT id FROM library_notes ORDER BY id ASC')
          .all() as Array<{ id: string }>;
        assert.deepEqual(
          notesInBackup.map((n) => n.id),
          ['note-public'],
          'Unencrypted backup must scrub [OFF_RECORD] rows from staged projects.db',
        );
      } finally {
        stagedDb.close();
      }
      const liveNotesCount = (
        getProjectsDb().prepare('SELECT COUNT(*) AS c FROM library_notes').get() as { c: number }
      ).c;
      assert.equal(liveNotesCount, 2, 'Live projects.db must remain untouched after backup scrubbing');

      // (iii) Encrypted backup with includeSensitiveAudio: true succeeds
      const encrypted = createFullBackup({
        passphrase: 'strong-embargo-passphrase-2026',
        includeSensitiveAudio: true,
      });
      const encryptedBuf = fs.readFileSync(encrypted.run.archivePath);
      assert.equal(isEncryptedBackupBuffer(encryptedBuf), true);

      // Restore encrypted backup and confirm projects.db is restored
      const restoreReceipt = restoreFullBackup(encrypted.run.archivePath, {
        passphrase: 'strong-embargo-passphrase-2026',
      });
      assert.ok(restoreReceipt.restoredDatabases.includes('projects.db'));
      assert.ok(fs.existsSync(getProjectsDbPath()));

      // (iv) Portable Project Bundle exports scholarly rows & restores them cleanly
      const bundle = exportProjectBundleZip(session.id);
      const bundleEntries = extractZipArchive(bundle.buffer);
      assert.ok(bundleEntries.has('project-bundle.json'));
      const bundlePayload = JSON.parse(bundleEntries.get('project-bundle.json')!.toString('utf8')) as {
        scholarlyFeatures?: {
          trackedTerms: Array<Record<string, unknown>>;
          metaAnalysisStudies: Array<Record<string, unknown>>;
          libraryNotes: Array<Record<string, unknown>>;
        };
      };
      assert.ok(bundlePayload.scholarlyFeatures, 'Bundle must include scholarlyFeatures');
      assert.equal(bundlePayload.scholarlyFeatures.trackedTerms.length, 1);
      assert.equal(bundlePayload.scholarlyFeatures.metaAnalysisStudies.length, 1);
      assert.equal(
        bundlePayload.scholarlyFeatures.libraryNotes.length,
        1,
        'Portable bundle must filter out [OFF_RECORD] library_notes',
      );

      // Import bundle into a new session ID and confirm scholarly rows were restored under new councilId
      const imported = importProjectBundle(bundle.buffer, { conflictPolicy: 'new_id' });
      const restoredTerms = getProjectsDb()
        .prepare('SELECT term FROM tracked_terms WHERE session_id = ?')
        .all(imported.councilId) as Array<{ term: string }>;
      assert.deepEqual(restoredTerms.map((t) => t.term), ['resilience']);

      const restoredMeta = getProjectsDb()
        .prepare('SELECT study_label FROM meta_analysis_studies WHERE session_id = ?')
        .all(imported.councilId) as Array<{ study_label: string }>;
      assert.deepEqual(restoredMeta.map((m) => m.study_label), ['Coast 2024']);

      // (v) Portable bundle MUST throw EmbargoExportError if manuscript leaks [OFF_RECORD]
      getChatsDb()
        .prepare('UPDATE chat_sessions SET report_markdown = ? WHERE id = ?')
        .run(
          'Leaked draft with [OFF_RECORD] Confidential source revealed internal suppression memo.',
          session.id,
        );
      assert.throws(
        () => exportProjectBundleZip(session.id),
        (err: unknown) => err instanceof EmbargoExportError,
      );
    } finally {
      env.cleanup();
    }
  });

  it('(e) FeatureRuntime L1/L2 cache eviction strictly respects configured byte limits & diagnostics/prune work end-to-end', async () => {
    const env = createIsolatedEnv('council-cache-soak-');
    try {
      const l1MaxBytes = 10_000;
      const l2MaxBytes = 22_000;
      const runtime = new FeatureRuntime({
        namespace: 'soak-cache-test',
        l1MaxBytes,
        l1MaxEntries: 100,
        l1TtlMs: 60_000,
        l2MaxBytes,
        registerGlobally: false,
      });

      // Insert 15 entries of ~2.5 KB each (total ~37.5 KB > both L1 10KB & L2 22KB)
      for (let i = 0; i < 15; i += 1) {
        const contentHash = computeStableHash(['soak-item', i]);
        const payload = { index: i, body: 'X'.repeat(2_400) };
        const res = await runtime.getOrCompute(
          {
            feature: i % 2 === 0 ? 'novelty' : 'coherence',
            contentHash,
            version: 'v1',
          },
          async () => payload,
        );
        assert.equal(res.source, 'compute');

        const l1 = runtime.getL1Stats();
        assert.ok(
          l1.l1BytesUsed <= l1MaxBytes,
          `L1 exceeded byte cap after insert ${i}: ${l1.l1BytesUsed} > ${l1MaxBytes}`,
        );
      }

      const detailed = runtime.getDetailedStats();
      assert.ok(detailed.evictions > 0, `Expected L1 evictions > 0, got ${detailed.evictions}`);
      assert.ok(detailed.l1BytesUsed <= l1MaxBytes);
      assert.ok(
        detailed.l2.totalBytes <= l2MaxBytes,
        `L2 exceeded byte cap: ${detailed.l2.totalBytes} > ${l2MaxBytes}`,
      );

      // Verify L1 hit on the most recently inserted key
      const lastHash = computeStableHash(['soak-item', 14]);
      const l1Hit = await runtime.getOrCompute(
        { feature: 'novelty', contentHash: lastHash, version: 'v1' },
        async () => {
          throw new Error('Should not recompute on L1 hit');
        },
      );
      assert.equal(l1Hit.source, 'L1');

      // Clear L1 -> same key must now hit L2 SQLite
      runtime.clearL1();
      assert.equal(runtime.getL1Stats().l1Entries, 0);
      const l2Hit = await runtime.getOrCompute(
        { feature: 'novelty', contentHash: lastHash, version: 'v1' },
        async () => {
          throw new Error('Should not recompute on L2 hit');
        },
      );
      assert.equal(l2Hit.source, 'L2');

      // Verify collectScholarlyFeaturesDiagnostics reflects live projects.db + cache tables
      invalidateDatabaseDiagnosticsCache();
      const diag = collectScholarlyFeaturesDiagnostics({ bypassCache: true });
      assert.equal(diag.projectsDb.exists, true);
      assert.ok(diag.projectsDb.userVersion >= 10);
      assert.ok(diag.cache.l2Entries > 0);
      assert.ok(diag.cache.l2BytesUsed > 0);

      // Prune L2 down to 0 bytes + clear L1
      const pruned = runtime.pruneL2(0);
      runtime.clearL1();
      assert.ok(pruned.evictedCount > 0);
      assert.equal(pruned.remainingEntries, 0);
      assert.equal(pruned.remainingBytes, 0);

      invalidateDatabaseDiagnosticsCache();
      const diagAfterPrune = collectScholarlyFeaturesDiagnostics({ bypassCache: true });
      assert.equal(diagAfterPrune.cache.l2Entries, 0);
      assert.equal(diagAfterPrune.cache.l2BytesUsed, 0);
    } finally {
      env.cleanup();
    }
  });

  it('(f) V8 heap growth remains strictly bounded across repeated multi-feature compute/scan runs & buildSystemDiagnostics stays backward compatible', async () => {
    const env = createIsolatedEnv('council-heap-soak-');
    try {
      const runtime = new FeatureRuntime({
        namespace: 'heap-soak',
        l1MaxBytes: 512 * 1024,
        l2MaxBytes: 1024 * 1024,
        registerGlobally: false,
      });

      const sampleStudies: MetaStudyRecord[] = [
        {
          id: 'h1',
          sessionId: 'sess-h',
          analysisName: 'Soak',
          effectMetric: 'MD',
          docId: null,
          studyLabel: 'S1',
          year: 2022,
          rawInputs: { n1: 40, mean1: 12.5, sd1: 3.2, n2: 40, mean2: 10.1, sd2: 3.4 },
          pdfPage: 1,
          pdfBbox: null,
          sourceTableCellText: '12.5 vs 10.1',
          confirmed: true,
          confirmedAt: Date.now(),
          excludedReason: null,
        },
        {
          id: 'h2',
          sessionId: 'sess-h',
          analysisName: 'Soak',
          effectMetric: 'MD',
          docId: null,
          studyLabel: 'S2',
          year: 2023,
          rawInputs: { n1: 55, mean1: 13.1, sd1: 2.9, n2: 52, mean2: 10.4, sd2: 3.1 },
          pdfPage: 2,
          pdfBbox: null,
          sourceTableCellText: '13.1 vs 10.4',
          confirmed: true,
          confirmedAt: Date.now(),
          excludedReason: null,
        },
      ];

      // Warm-up iteration before sampling baseline heap
      runMetaAnalysis(sampleStudies, 'MD');
      const baselineHeapBytes = process.memoryUsage().heapUsed;

      for (let iter = 0; iter < 40; iter += 1) {
        const meta = runMetaAnalysis(sampleStudies, 'MD');
        assert.ok(meta.fixed && meta.random);

        const embargo = checkManuscriptEmbargoGate(
          `Iteration ${iter} public synthesis paragraph discussing open statistical outcomes.`,
          [
            {
              id: `seg-${iter}`,
              classification: 'off_record',
              text: 'Confidential source testimony not appearing in this iteration.',
            },
          ],
        );
        assert.equal(embargo.allowed, true);

        await runtime.getOrCompute(
          {
            feature: 'meta',
            contentHash: computeStableHash(['iter', iter % 10]),
            version: 'v1',
          },
          async () => ({ iter, pooled: meta.random?.effect ?? 0, pad: 'M'.repeat(4_096) }),
        );
      }

      const finalHeapBytes = process.memoryUsage().heapUsed;
      const heapDeltaMb = (finalHeapBytes - baselineHeapBytes) / (1024 * 1024);
      assert.ok(
        heapDeltaMb < 64,
        `Expected V8 heap growth < 64 MB across 40 soak cycles, observed ${heapDeltaMb.toFixed(2)} MB`,
      );

      // Verify buildSystemDiagnostics preserves the 5 core databases contract AND includes scholarlyFeatures
      const sysDiag = buildSystemDiagnostics({
        activeRuns: [],
        bypassDbCache: true,
      });
      assert.equal(sysDiag.databases.length, 5, 'Core databases array must preserve length 5');
      assert.ok(sysDiag.scholarlyFeatures, 'scholarlyFeatures telemetry must be populated');
      assert.equal(sysDiag.scholarlyFeatures.projectsDb.exists, true);
      assert.ok(sysDiag.scholarlyFeatures.featureTables.length >= 17);
    } finally {
      env.cleanup();
    }
  });
});
