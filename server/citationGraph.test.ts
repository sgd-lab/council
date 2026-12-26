import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import express from 'express';
import {
  getSchemaUserVersion,
  rollbackMigrations,
  runMigrations,
} from './dbMigrations';
import {
  closeLibraryDb,
  computeSha256,
  getLibraryDb,
  LIBRARY_DB_MIGRATIONS,
  setLibraryDbPathForTests,
  upsertLibraryDocument,
} from './libraryDb';
import {
  closeChatsDb,
  loadPrisma2020State,
  saveCouncilSessionToDb,
  setChatsDbPathForTests,
} from './chatsDb';
import { removeCouncilSession } from './councilEngine';
import { setWorkspacesRootForTests } from './workspaceStore';
import {
  AirGapViolationError,
  enableAirGapMode,
  installAirGapGuard,
  resetAirGapGuardForTests,
} from './airGapGuard';
import {
  analyzeCitationGraph,
  buildOrExpandCitationGraph,
  computePaperKey,
  findMissingKeyPapers,
  getCitationGraphForCouncil,
  snowballCouncilToPrisma,
} from './citationGraphService';
import {
  ackResearchAlertHit,
  checkResearchAlertNow,
  createResearchAlert,
  deleteResearchAlert,
  getAlertsFeatureFlag,
  listResearchAlertsSnapshot,
  runDueResearchAlertsTick,
  setAlertsFeatureFlag,
} from './researchAlerts';
import { createCitationGraphRouter } from './routes/citationGraphRoutes';
import type { Prisma2020State } from './prismaEngine';
import type {
  CitationGraphEdge,
  CitationGraphNode,
  CouncilSession,
  EvidenceRecord,
} from '../src/council/types';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function tableExists(db: DatabaseSync, name: string): boolean {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'view') AND name = ?")
    .get(name) as { name?: string } | undefined;
  return Boolean(row?.name);
}

function makeTestSession(id: string, evidence: EvidenceRecord[]): CouncilSession {
  const now = new Date().toISOString();
  return {
    id,
    title: 'WS5 Citation Graph Test',
    researchBrief: 'Evaluate sulfide solid-state electrolytes.',
    status: 'active',
    orchestrationStage: 'idle',
    createdAt: now,
    updatedAt: now,
    activeBranchId: 'main',
    defaultModel: 'gemini-2.5-flash',
    defaultThinkingLevel: 'LOW',
    researchMode: 'fast',
    providerPolicy: { mode: 'auto', enabledProviders: ['openalex'], fallbackToGoogleSearch: true },
    members: [],
    channels: [{ name: 'main', topic: 'Main channel', createdBy: 'coordinator', createdAt: now, archived: false }],
    board: [],
    chat: [],
    sections: [],
    citations: [],
    evidence,
    liveActivities: [],
    report: {
      title: 'WS5 Report',
      markdown: '',
      revision: 0,
      wordCount: 0,
      updatedAt: now,
      editedByUser: false,
    },
    monitor: {
      cronActive: false,
      dormant: false,
      intervalSeconds: 30,
      tickCount: 0,
      quietTicks: 0,
      ticksSinceLastAlert: 0,
      alertsForCurrentStall: 0,
      lastTickAt: null,
      lastStallSignature: null,
      repingedMembers: [],
    },
    view: {
      version: 1,
      as_of_seq: 0,
      updated_at: now,
      goal: { title: 'Test WS5', line: 'Test WS5' },
      headline: 'Test WS5',
      running_summary: '',
      phase: { label: 'Init', index: 0, total: 1 },
      threads: [],
      workstreams: [],
      attention: [],
      milestones: [],
      risks: [],
      now: {},
    },
    boardSeq: 0,
    prefs: [],
  };
}

function makeOpenAlexWorkJson(opts: {
  id: string;
  doi?: string;
  title: string;
  year: number;
  venue?: string;
  citations: number;
  authors?: string[];
  refs?: string[];
  related?: string[];
}) {
  return {
    id: `https://openalex.org/${opts.id}`,
    doi: opts.doi ? `https://doi.org/${opts.doi}` : undefined,
    display_name: opts.title,
    publication_year: opts.year,
    publication_date: `${opts.year}-05-01`,
    cited_by_count: opts.citations,
    is_retracted: false,
    abstract_inverted_index: { Solid: [0], state: [1], electrolyte: [2], study: [3] },
    referenced_works: (opts.refs ?? []).map((r) => `https://openalex.org/${r}`),
    related_works: (opts.related ?? []).map((r) => `https://openalex.org/${r}`),
    open_access: { is_oa: true, oa_url: `https://example.org/${opts.id}.pdf` },
    primary_location: {
      landing_page_url: `https://example.org/${opts.id}`,
      source: { display_name: opts.venue ?? 'Nature Energy' },
    },
    authorships: (opts.authors ?? ['Ada Lovelace']).map((name) => ({
      author: { display_name: name },
    })),
  };
}

function createFixtureFetch(): { fetchImpl: typeof fetch; calls: string[] } {
  const calls: string[] = [];

  const worksById: Record<string, ReturnType<typeof makeOpenAlexWorkJson>> = {
    W100001: makeOpenAlexWorkJson({
      id: 'W100001',
      doi: '10.1000/seed-a',
      title: 'Sulfide Electrolytes for Solid State Batteries',
      year: 2022,
      citations: 420,
      authors: ['Alice Chen', 'Bob Rao'],
      refs: ['W200001', 'W200002'],
      related: ['W400001'],
    }),
    W100002: makeOpenAlexWorkJson({
      id: 'W100002',
      doi: '10.1000/seed-b',
      title: 'Argydodite Interface Stability in Batteries',
      year: 2023,
      citations: 180,
      authors: ['Carol Lin'],
      refs: ['W200001', 'W200003'],
      related: ['W400001'],
    }),
    W200001: makeOpenAlexWorkJson({
      id: 'W200001',
      doi: '10.1000/foundational-ref',
      title: 'Foundational Superionic Lithium Conductor',
      year: 2016,
      citations: 3100,
      authors: ['David Kato'],
    }),
    W200002: makeOpenAlexWorkJson({
      id: 'W200002',
      doi: '10.1000/ref-two',
      title: 'Dendrite Mechanics in Solid Electrolytes',
      year: 2019,
      citations: 740,
      authors: ['Elena Park'],
    }),
    W200003: makeOpenAlexWorkJson({
      id: 'W200003',
      doi: '10.1000/ref-three',
      title: 'Halide Interlayers for Cathode Protection',
      year: 2021,
      citations: 290,
      authors: ['Frank Wu'],
    }),
    W300001: makeOpenAlexWorkJson({
      id: 'W300001',
      doi: '10.1000/forward-a',
      title: 'High-Rate Solid Battery Cycling at 2025',
      year: 2025,
      citations: 65,
      authors: ['Grace Hopper'],
    }),
    W400001: makeOpenAlexWorkJson({
      id: 'W400001',
      doi: '10.1000/related-a',
      title: 'Polymer-Sulfide Composite Membranes',
      year: 2024,
      citations: 112,
      authors: ['Henry Ng'],
    }),
  };

  const jsonRes = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    });

  const fetchImpl: typeof fetch = async (input) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    calls.push(url);

    // Crossref single DOI lookup (includes reference[] DOIs)
    if (url.startsWith('https://api.crossref.org/works/10.1000%2Fcrossref-seed')) {
      return jsonRes({
        message: {
          title: ['Crossref-Only Electrolyte Study'],
          DOI: '10.1000/crossref-seed',
          'is-referenced-by-count': 88,
          'container-title': ['Joule'],
          published: { 'date-parts': [[2024]] },
          author: [{ given: 'Maya', family: 'Patel' }],
          reference: [
            { DOI: '10.1000/foundational-ref' },
            { DOI: '10.1000/cr-ref-only' },
          ],
        },
      });
    }

    // Crossref search query (for research alerts)
    if (url.startsWith('https://api.crossref.org/works?')) {
      return jsonRes({
        message: {
          items: [
            {
              DOI: '10.1000/alert-cr-1',
              title: ['Fresh Crossref Alert Paper on Sulfides'],
              author: [{ given: 'Liam', family: 'OConnor' }],
              'container-title': ['ACS Energy Letters'],
              published: { 'date-parts': [[2026]] },
              'is-referenced-by-count': 12,
              URL: 'https://doi.org/10.1000/alert-cr-1',
              reference: [{ DOI: '10.1000/foundational-ref' }],
            },
          ],
        },
      });
    }

    // OpenAlex search (for research alerts)
    if (url.startsWith('https://api.openalex.org/works?search=')) {
      return jsonRes({
        results: [
          makeOpenAlexWorkJson({
            id: 'W500001',
            doi: '10.1000/alert-oa-1',
            title: 'Breakthrough Alert Sulfide Electrolyte 2026',
            year: 2026,
            citations: 19,
            authors: ['Nora Diaz'],
          }),
          // Duplicate DOI with Crossref alert item above to verify dedup
          makeOpenAlexWorkJson({
            id: 'W500002',
            doi: '10.1000/alert-cr-1',
            title: 'Fresh Crossref Alert Paper on Sulfides',
            year: 2026,
            citations: 12,
          }),
        ],
      });
    }

    // OpenAlex single work lookup by DOI or ID
    if (url.includes('api.openalex.org/works/https://doi.org/')) {
      const doiEncoded = url.split('/works/https://doi.org/')[1]?.split('?')[0] ?? '';
      const doi = decodeURIComponent(doiEncoded).toLowerCase();
      const match = Object.values(worksById).find((w) => w.doi?.toLowerCase().endsWith(doi));
      return match ? jsonRes(match) : jsonRes({ error: 'Not found' }, 404);
    }

    const singleIdMatch = url.match(/api\.openalex\.org\/works\/(W\d+)/i);
    if (singleIdMatch) {
      const w = worksById[singleIdMatch[1].toUpperCase()];
      return w ? jsonRes(w) : jsonRes({ error: 'Not found' }, 404);
    }

    // OpenAlex batch ID lookup
    if (url.includes('filter=openalex:')) {
      const m = url.match(/filter=openalex:([^,&]+)/);
      const ids = decodeURIComponent(m?.[1] ?? '').split('|').map((s) => s.toUpperCase());
      const results = ids.map((id) => worksById[id]).filter(Boolean);
      return jsonRes({ results });
    }

    // OpenAlex forward cites lookup
    if (url.includes('filter=cites:')) {
      if (url.includes('W100001')) {
        return jsonRes({ results: [worksById.W300001] });
      }
      return jsonRes({ results: [] });
    }

    return jsonRes({ error: `Unmocked URL: ${url}` }, 404);
  };

  return { fetchImpl, calls };
}

async function startTestServer(fetchImpl: typeof fetch): Promise<{
  baseUrl: string;
  close: () => Promise<void>;
}> {
  const app = express();
  app.use(express.json());
  app.use(createCitationGraphRouter({ fetchImpl }));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert(addr && typeof addr !== 'string');
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe('WS5: Citation Graph, Clustering, Snowballing & Research Alerts', () => {
  let tmpDir: string;
  let councilId: string;

  beforeEach(() => {
    resetAirGapGuardForTests();
    tmpDir = makeTempDir('council-ws5-');
    setWorkspacesRootForTests(path.join(tmpDir, 'workspaces'));
    setLibraryDbPathForTests(path.join(tmpDir, 'library.db'));
    setChatsDbPathForTests(path.join(tmpDir, 'chats.db'));
    councilId = `ws5-sess-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
  });

  afterEach(() => {
    resetAirGapGuardForTests();
    try {
      removeCouncilSession(councilId);
    } catch {
      void 0;
    }
    closeLibraryDb();
    closeChatsDb();
    setLibraryDbPathForTests(null);
    setChatsDbPathForTests(null);
    setWorkspacesRootForTests(null);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('wraps library.db v1 baseline, applies v2, rolls back v2 -> v1 preserving documents cleanly', () => {
    const legacyDbPath = path.join(tmpDir, 'legacy-library.db');
    const db = new DatabaseSync(legacyDbPath);
    db.exec('PRAGMA foreign_keys = ON;');
    try {
      // Simulate a pre-WS5 v0 database with an existing documents row.
      LIBRARY_DB_MIGRATIONS[0].up(db);
      assert.equal(getSchemaUserVersion(db), 0);
      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO documents (
          id, sha256, filename, title, kind, mime_type, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run('doc-legacy-1', 'abc123', 'paper.pdf', 'Legacy Solid Electrolyte Paper', 'pdf', 'application/pdf', now, now);

      // Apply v1 baseline + v2 citation_graph_and_alerts_v2
      const res = runMigrations(db, LIBRARY_DB_MIGRATIONS, 2);
      assert.equal(res.fromVersion, 0);
      assert.equal(res.toVersion, 2);
      assert.deepEqual(res.applied, [1, 2]);
      for (const tbl of [
        'citation_graph_nodes',
        'citation_graph_edges',
        'research_alerts',
        'research_alert_hits',
      ]) {
        assert.equal(tableExists(db, tbl), true, `Expected ${tbl} after v2 migration`);
      }

      // Verify relation CHECK constraint and alert FK cascade
      db.prepare(
        `INSERT INTO citation_graph_nodes (paper_key, title, updated_at) VALUES (?, ?, ?)`,
      ).run('doi:10.1000/a', 'Paper A', now);
      db.prepare(
        `INSERT INTO citation_graph_nodes (paper_key, title, updated_at) VALUES (?, ?, ?)`,
      ).run('doi:10.1000/b', 'Paper B', now);
      assert.throws(() => {
        db.prepare(
          `INSERT INTO citation_graph_edges (source_key, target_key, relation, weight, provider, created_at)
           VALUES ('doi:10.1000/a', 'doi:10.1000/b', 'invalid_rel', 1.0, 'test', ?)`,
        ).run(now);
      });
      db.prepare(
        `INSERT INTO research_alerts (id, query, created_at) VALUES ('a1', 'solid state', ?)`,
      ).run(now);
      db.prepare(
        `INSERT INTO research_alert_hits (id, alert_id, paper_key, title, created_at)
         VALUES ('h1', 'a1', 'doi:10.1000/a', 'Paper A', ?)`,
      ).run(now);
      db.prepare(`DELETE FROM research_alerts WHERE id = 'a1'`).run();
      assert.equal(
        db.prepare(`SELECT id FROM research_alert_hits WHERE id = 'h1'`).get(),
        undefined,
        'Expected ON DELETE CASCADE to remove alert hit',
      );

      // Rollback v2 -> v1 and confirm documents row is preserved cleanly
      const rb = rollbackMigrations(db, LIBRARY_DB_MIGRATIONS, 1);
      assert.equal(rb.fromVersion, 2);
      assert.equal(rb.toVersion, 1);
      assert.deepEqual(rb.rolledBack, [2]);
      assert.equal(tableExists(db, 'citation_graph_nodes'), false);
      assert.equal(tableExists(db, 'citation_graph_edges'), false);
      assert.equal(tableExists(db, 'research_alerts'), false);
      assert.equal(tableExists(db, 'research_alert_hits'), false);
      const preservedDoc = db
        .prepare(`SELECT id, title FROM documents WHERE id = 'doc-legacy-1'`)
        .get() as { id?: string; title?: string } | undefined;
      assert.equal(preservedDoc?.title, 'Legacy Solid Electrolyte Paper');

      // Baseline safety guard refuses to wipe non-empty documents table
      assert.throws(
        () => rollbackMigrations(db, LIBRARY_DB_MIGRATIONS, 0),
        /non-empty/i,
      );
    } finally {
      db.close();
    }
  });

  it('expands OpenAlex + Crossref graph, deduplicates nodes, links library docs, and honors offlineOnly & air-gap', async () => {
    const { fetchImpl, calls } = createFixtureFetch();

    // Seed a matching document in library.db so in_library_doc_id links automatically
    const libDoc = upsertLibraryDocument({
      sha256: computeSha256('seed-a'),
      filename: 'seed-a.pdf',
      title: 'Sulfide Electrolytes for Solid State Batteries',
      doi: '10.1000/seed-a',
      kind: 'pdf',
      mimeType: 'application/pdf',
      sizeBytes: 120,
      pages: [{ pageNumber: 1, text: 'Sulfide electrolyte study', wordCount: 3 }],
      chunks: [],
    });

    const seedEv: EvidenceRecord[] = [
      {
        id: 'ev-1',
        provider: 'openalex',
        query: 'sulfide',
        url: 'https://doi.org/10.1000/seed-a',
        title: 'Sulfide Electrolytes for Solid State Batteries',
        rawSnippet: 'Seed A',
        extractedFacts: [],
        retrievedBy: 'scout',
        retrievedAt: new Date().toISOString(),
        doi: '10.1000/seed-a',
        openAlexId: 'W100001',
      },
      {
        id: 'ev-2',
        provider: 'openalex',
        query: 'sulfide',
        url: 'https://doi.org/10.1000/seed-b',
        title: 'Argydodite Interface Stability in Batteries',
        rawSnippet: 'Seed B',
        extractedFacts: [],
        retrievedBy: 'scout',
        retrievedAt: new Date().toISOString(),
        doi: '10.1000/seed-b',
        openAlexId: 'W100002',
      },
      {
        id: 'ev-3',
        provider: 'crossref',
        query: 'sulfide',
        url: 'https://doi.org/10.1000/crossref-seed',
        title: 'Crossref-Only Electrolyte Study',
        rawSnippet: 'Seed C',
        extractedFacts: [],
        retrievedBy: 'scout',
        retrievedAt: new Date().toISOString(),
        doi: '10.1000/crossref-seed',
      },
    ];
    saveCouncilSessionToDb(makeTestSession(councilId, seedEv));

    const built = await buildOrExpandCitationGraph({
      councilId,
      includeRelated: true,
      includeForward: true,
      fetchImpl,
    });

    assert.equal(built.seedsProcessed, 3);
    assert.ok(built.graph.stats.nodeCount >= 7, `Expected >=7 nodes, got ${built.graph.stats.nodeCount}`);
    assert.ok(built.graph.stats.edgeCountsByRelation.cites >= 4);
    assert.ok(built.graph.stats.edgeCountsByRelation.cited_by >= 1);
    assert.ok(built.graph.stats.edgeCountsByRelation.related >= 1);
    assert.ok(built.graph.stats.edgeCountsByRelation.co_cited >= 1);

    // Seed A linked to library doc; Foundational Ref deduplicated across OpenAlex + Crossref
    const seedANode = built.graph.nodes.find((n) => n.doi === '10.1000/seed-a');
    assert.equal(seedANode?.inLibraryDocId, libDoc.id);
    const foundationalNodes = built.graph.nodes.filter((n) => n.doi === '10.1000/foundational-ref');
    assert.equal(foundationalNodes.length, 1, 'Expected foundational ref deduplicated across OpenAlex & Crossref');
    const crRefNode = built.graph.nodes.find((n) => n.doi === '10.1000/cr-ref-only');
    assert.ok(crRefNode, 'Expected Crossref reference[] DOI node persisted');

    // Missing key papers surfaces foundational ref (cited by all 3 seeds!) and excludes library doc seed-a
    assert.ok(built.graph.missingKeyPapers.length >= 2);
    assert.equal(built.graph.missingKeyPapers[0].doi, '10.1000/foundational-ref');
    assert.ok(built.graph.missingKeyPapers[0].citedBySeedCount >= 2);
    assert.equal(
      built.graph.missingKeyPapers.some((m) => m.doi === '10.1000/seed-a'),
      false,
      'Already-collected seed/library paper must not appear in missingKeyPapers',
    );

    // offlineOnly makes zero HTTP calls
    const beforeOfflineCalls = calls.length;
    const offline = await buildOrExpandCitationGraph({
      councilId,
      offlineOnly: true,
      fetchImpl,
    });
    assert.equal(calls.length, beforeOfflineCalls);
    assert.ok(offline.graph.stats.nodeCount >= 7);

    // Air-gap mode blocks online build cleanly
    installAirGapGuard({ enabled: true });
    enableAirGapMode('runtime');
    await assert.rejects(
      () => buildOrExpandCitationGraph({ councilId, offlineOnly: false, fetchImpl }),
      (err) => err instanceof AirGapViolationError,
    );
  });

  it('computes deterministic co-citation clusters, seminal bridge papers, and missing-key rankings', () => {
    const now = new Date().toISOString();
    const mkNode = (key: string, title: string, year: number, citations: number, opts?: Partial<CitationGraphNode>): CitationGraphNode => ({
      paperKey: key,
      doi: key.startsWith('doi:') ? key.slice(4) : null,
      title,
      authors: ['Author X'],
      year,
      citationCount: citations,
      influentialScore: 0,
      isSeminal: false,
      updatedAt: now,
      ...opts,
    });

    const nodes: CitationGraphNode[] = [
      // Cluster A: solid batteries
      mkNode('a1', 'Solid Battery Seed One', 2023, 80, { isSeed: true, inEvidenceIds: ['ev-1'] }),
      mkNode('a2', 'Solid Battery Seed Two', 2024, 60, { isSeed: true, inEvidenceIds: ['ev-2'] }),
      mkNode('hub', 'Foundational Battery Electrolyte Hub', 2015, 4500),
      // Cluster B: neural potentials
      mkNode('b1', 'Neural Force Field Seed', 2023, 70, { isSeed: true, inEvidenceIds: ['ev-3'] }),
      mkNode('b2', 'Neural Force Field Followup', 2024, 55),
      mkNode('b3', 'Equivariant Graph Potential', 2021, 900),
    ];

    const edges: CitationGraphEdge[] = [
      { sourceKey: 'a1', targetKey: 'hub', relation: 'cites', weight: 1, provider: 'test', createdAt: now },
      { sourceKey: 'a2', targetKey: 'hub', relation: 'cites', weight: 1, provider: 'test', createdAt: now },
      { sourceKey: 'b1', targetKey: 'hub', relation: 'cites', weight: 1, provider: 'test', createdAt: now },
      { sourceKey: 'b1', targetKey: 'b3', relation: 'cites', weight: 1, provider: 'test', createdAt: now },
      { sourceKey: 'b2', targetKey: 'b3', relation: 'cites', weight: 1, provider: 'test', createdAt: now },
      { sourceKey: 'a1', targetKey: 'b3', relation: 'cites', weight: 1, provider: 'test', createdAt: now },
    ];

    const analysis = analyzeCitationGraph(nodes, edges, { currentYear: 2026 });
    assert.ok(analysis.coCitedEdges.length >= 1, 'Expected co_cited edges generated');
    assert.ok(analysis.clusters.length >= 1, 'Expected clusters identified');
    const hub = analysis.nodes.find((n) => n.paperKey === 'hub');
    assert.equal(hub?.isSeminal, true, 'Expected high-in-degree bridge hub marked seminal');
    assert.equal(hub?.inDegree, 3);

    const missing = findMissingKeyPapers(analysis.nodes, analysis.edges, 5);
    assert.equal(missing[0].paperKey, 'hub');
    assert.match(missing[0].rationale, /3 corpus papers/i);
    assert.equal(missing.some((m) => m.paperKey === 'a1'), false);
  });

  it('snowballs forward and backward candidates into PRISMA 2020 without duplicates', async () => {
    const { fetchImpl } = createFixtureFetch();
    const seedEv: EvidenceRecord[] = [
      {
        id: 'ev-1',
        provider: 'openalex',
        query: 'sulfide',
        url: 'https://doi.org/10.1000/seed-a',
        title: 'Sulfide Electrolytes for Solid State Batteries',
        rawSnippet: 'Seed A',
        extractedFacts: [],
        retrievedBy: 'scout',
        retrievedAt: new Date().toISOString(),
        doi: '10.1000/seed-a',
        openAlexId: 'W100001',
      },
    ];
    saveCouncilSessionToDb(makeTestSession(councilId, seedEv));

    await buildOrExpandCitationGraph({ councilId, fetchImpl });

    const first = await snowballCouncilToPrisma({
      councilId,
      direction: 'both',
      limit: 20,
      offlineOnly: true,
    });
    assert.ok(first.addedCount >= 3, `Expected >=3 snowballed papers, got ${first.addedCount}`);
    assert.ok(first.backwardAdded >= 2);
    assert.ok(first.forwardAdded >= 1);

    const prismaState = loadPrisma2020State<Prisma2020State>(councilId);
    assert(prismaState);
    assert.equal(prismaState.counts.unscreenedCount, 1 + first.addedCount);
    const sources = new Set(
      Object.values(prismaState.records).map((r) => r.identificationSource).filter(Boolean),
    );
    assert.equal(sources.has('citation_snowballing_backward'), true);
    assert.equal(sources.has('citation_snowballing_forward'), true);

    // Second run must deduplicate cleanly with zero additions
    const second = await snowballCouncilToPrisma({
      councilId,
      direction: 'both',
      limit: 20,
      offlineOnly: true,
    });
    assert.equal(second.addedCount, 0);
    assert.ok(second.skippedDuplicates >= first.addedCount);
  });

  it('manages opt-in research alerts with dedup, air-gap refusal, ack-to-PRISMA, and REST routes', async () => {
    const { fetchImpl, calls } = createFixtureFetch();
    saveCouncilSessionToDb(makeTestSession(councilId, []));

    // Default flag is strictly opt-in (false)
    assert.equal(getAlertsFeatureFlag(), false);

    // Direct unit check on alert lifecycle
    const alert = createResearchAlert({
      councilId,
      query: 'sulfide solid electrolyte',
      providerScope: ['openalex', 'crossref'],
      intervalHours: 12,
      enabled: true,
    });
    assert.equal(getAlertsFeatureFlag(), true);

    const check1 = await checkResearchAlertNow(alert.id, { fetchImpl });
    assert.equal(check1.checked, true);
    assert.equal(check1.blockedByAirGap, false);
    // 2 unique DOIs (alert-oa-1 and alert-cr-1; duplicate DOI merged cleanly)
    assert.equal(check1.newHits.length, 2);

    const check2 = await checkResearchAlertNow(alert.id, { fetchImpl });
    assert.equal(check2.checked, true);
    assert.equal(check2.newHits.length, 0, 'Expected zero duplicate hits on second check');

    // Ack one hit and import directly into PRISMA
    const ackRes = ackResearchAlertHit(check1.newHits[0].id, {
      seen: true,
      sendToPrisma: true,
      councilId,
    });
    assert.equal(ackRes.hit?.seen, true);
    assert.equal(ackRes.hit?.importedToPrisma, true);
    assert.ok(ackRes.importedEvidenceId);

    // Air-gap refuses alert checks and pauses scheduler tick cleanly
    installAirGapGuard({ enabled: true });
    enableAirGapMode('runtime');
    const callsBefore = calls.length;
    const blocked = await checkResearchAlertNow(alert.id, { fetchImpl });
    assert.equal(blocked.checked, false);
    assert.equal(blocked.blockedByAirGap, true);
    const tick = await runDueResearchAlertsTick({ nowMs: Date.now() + 99 * 3_600_000, fetchImpl });
    assert.equal(tick.skippedAirGap, true);
    assert.equal(calls.length, callsBefore, 'No outbound calls allowed in air-gap mode');

    // Test REST routes end-to-end
    resetAirGapGuardForTests();
    const srv = await startTestServer(fetchImpl);
    try {
      const postBuild = await fetch(`${srv.baseUrl}/api/citation-graph/build`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ councilId, seedDois: ['10.1000/seed-a'] }),
      });
      assert.equal(postBuild.status, 200);
      const buildBody = (await postBuild.json()) as { graph: { stats: { nodeCount: number } } };
      assert.ok(buildBody.graph.stats.nodeCount >= 3);

      const getGraph = await fetch(`${srv.baseUrl}/api/citation-graph/${encodeURIComponent(councilId)}`);
      assert.equal(getGraph.status, 200);

      const postSnowball = await fetch(
        `${srv.baseUrl}/api/citation-graph/${encodeURIComponent(councilId)}/snowball`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ direction: 'backward', offlineOnly: true }),
        },
      );
      assert.equal(postSnowball.status, 200);
      const snowballBody = (await postSnowball.json()) as { addedCount: number };
      assert.ok(snowballBody.addedCount >= 1);

      const listAlerts = await fetch(`${srv.baseUrl}/api/research-alerts?councilId=${encodeURIComponent(councilId)}`);
      assert.equal(listAlerts.status, 200);
      const alertsBody = (await listAlerts.json()) as { unreadCount: number; alerts: Array<{ id: string }> };
      assert.equal(alertsBody.unreadCount, 1);

      const patchRes = await fetch(`${srv.baseUrl}/api/research-alerts/${encodeURIComponent(alert.id)}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ enabled: false }),
      });
      assert.equal(patchRes.status, 200);

      // Verify Air-Gap returns 403 over HTTP on /check and /build
      installAirGapGuard({ enabled: true });
      enableAirGapMode('runtime');
      const blockedCheck = await fetch(`${srv.baseUrl}/api/research-alerts/${encodeURIComponent(alert.id)}/check`, {
        method: 'POST',
      });
      assert.equal(blockedCheck.status, 403);
      const blockedBuild = await fetch(`${srv.baseUrl}/api/citation-graph/build`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ councilId, offlineOnly: false }),
      });
      assert.equal(blockedBuild.status, 403);
      resetAirGapGuardForTests();

      const delRes = await fetch(`${srv.baseUrl}/api/research-alerts/${encodeURIComponent(alert.id)}`, {
        method: 'DELETE',
      });
      assert.equal(delRes.status, 200);
      assert.equal(deleteResearchAlert(alert.id), false);
      const afterDel = listResearchAlertsSnapshot(councilId);
      assert.equal(afterDel.alerts.length, 0);
      assert.equal(afterDel.hits.length, 0);

      // Confirm paperKey helper determinism
      assert.equal(
        computePaperKey({ doi: 'https://doi.org/10.1000/XYZ', title: 'X' }),
        'doi:10.1000/xyz',
      );
      setAlertsFeatureFlag(false);
    } finally {
      await srv.close();
    }
  });

  it('backfills citation_graph_council_nodes from legacy metadata_json and uses indexed subgraph + co_cited delete queries', async () => {
    const db = getLibraryDb();
    const now = new Date().toISOString();

    // Seed legacy nodes directly into citation_graph_nodes across 2 councils + a shared 1-hop bridge & inter-neighbor edge
    db.exec('BEGIN IMMEDIATE');
    const insNode = db.prepare(
      `INSERT INTO citation_graph_nodes (
        paper_key, doi, openalex_id, title, authors_json, year, venue,
        citation_count, influential_score, is_seminal, cluster_id,
        in_library_doc_id, metadata_json, updated_at
      ) VALUES (?, ?, NULL, ?, '[]', 2024, 'Nature', 50, 0, 0, NULL, NULL, ?, ?)`,
    );
    insNode.run('doi:10.1000/c1-seed', '10.1000/c1-seed', 'Council 1 Seed', JSON.stringify({ councilIds: [councilId], seedForCouncilIds: [councilId] }), now);
    insNode.run('doi:10.1000/c1-nb-a', '10.1000/c1-nb-a', 'Neighbor A', JSON.stringify({ councilIds: [] }), now);
    insNode.run('doi:10.1000/c1-nb-b', '10.1000/c1-nb-b', 'Neighbor B', JSON.stringify({ councilIds: [] }), now);
    insNode.run('doi:10.1000/other-council', '10.1000/other-council', 'Unrelated Council Node', JSON.stringify({ councilIds: ['other-council-id'] }), now);

    const insEdge = db.prepare(
      `INSERT INTO citation_graph_edges (source_key, target_key, relation, weight, provider, created_at)
       VALUES (?, ?, ?, 1.0, 'openalex', ?)`,
    );
    insEdge.run('doi:10.1000/c1-seed', 'doi:10.1000/c1-nb-a', 'cites', now);
    insEdge.run('doi:10.1000/c1-seed', 'doi:10.1000/c1-nb-b', 'cites', now);
    // Edge between two 1-hop neighbors must still be included in subgraph parity
    insEdge.run('doi:10.1000/c1-nb-a', 'doi:10.1000/c1-nb-b', 'cites', now);
    insEdge.run('doi:10.1000/other-council', 'doi:10.1000/other-council', 'cites', now);
    db.exec('COMMIT');

    const graph = getCitationGraphForCouncil(councilId);
    const keys = new Set(graph.nodes.map((n) => n.paperKey));
    assert.equal(keys.has('doi:10.1000/c1-seed'), true);
    assert.equal(keys.has('doi:10.1000/c1-nb-a'), true);
    assert.equal(keys.has('doi:10.1000/c1-nb-b'), true);
    assert.equal(keys.has('doi:10.1000/other-council'), false, 'Unrelated council nodes must not leak into subgraph');
    assert.ok(
      graph.edges.some((e) => e.sourceKey === 'doi:10.1000/c1-nb-a' && e.targetKey === 'doi:10.1000/c1-nb-b'),
      'Edges between 1-hop neighbors must be preserved',
    );

    // Verify indexed EXPLAIN QUERY PLAN for co_cited delete & council node lookup
    const delPlanSrc = db
      .prepare("EXPLAIN QUERY PLAN DELETE FROM citation_graph_edges WHERE relation = 'co_cited' AND source_key IN (?, ?)")
      .all('doi:10.1000/c1-seed', 'doi:10.1000/c1-nb-a') as Array<{ detail: string }>;
    const delPlanTgt = db
      .prepare("EXPLAIN QUERY PLAN DELETE FROM citation_graph_edges WHERE relation = 'co_cited' AND target_key IN (?, ?)")
      .all('doi:10.1000/c1-seed', 'doi:10.1000/c1-nb-a') as Array<{ detail: string }>;
    assert.ok(
      delPlanSrc.some((r) => /idx_citation_edges_rel_source/i.test(r.detail)),
      `Expected idx_citation_edges_rel_source in plan: ${JSON.stringify(delPlanSrc)}`,
    );
    assert.ok(
      delPlanTgt.some((r) => /idx_citation_edges_rel_target/i.test(r.detail)),
      `Expected idx_citation_edges_rel_target in plan: ${JSON.stringify(delPlanTgt)}`,
    );

    // Offline persist rewrites co_cited edges cleanly via batched indexed DELETE
    const offline = await buildOrExpandCitationGraph({ councilId, offlineOnly: true });
    assert.equal(offline.graph.nodes.length, 3);
  });
});
