import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import {
  createWordAddinRouter,
  type WordAddinRouterDeps,
} from '../../server/routes/wordAddinRoutes';
import type {
  LibraryDocumentDetailFull,
  LibraryDocumentFull,
} from '../../server/libraryDb';
import {
  COUNCIL_BIBLIOGRAPHY_TAG,
  CouncilWordBridge,
  assertLoopbackBaseUrl,
  createOfficeWordHostAdapter,
  parseCitationControlTag,
  type OfficeWordContentControl,
  type OfficeWordGlobal,
  type WordBibliographyBlock,
  type WordCitationControlRecord,
  type WordHostAdapter,
} from './wordBridge';

class InMemoryWordHost implements WordHostAdapter {
  selectedText = '';
  controls: WordCitationControlRecord[] = [];
  bibliography: WordBibliographyBlock | null = null;
  bibliographyUpsertCalls = 0;

  async getSelectedText(): Promise<string> {
    return this.selectedText;
  }

  async insertCitationControl(tag: string, title: string, text: string): Promise<void> {
    this.controls.push({
      tag,
      title,
      text,
      itemIds: parseCitationControlTag(tag),
    });
  }

  async listCitationControls(): Promise<WordCitationControlRecord[]> {
    return this.controls.map((c) => ({ ...c, itemIds: [...c.itemIds] }));
  }

  async updateCitationControl(tag: string, text: string): Promise<boolean> {
    const target = this.controls.find((c) => c.tag === tag);
    if (!target) return false;
    target.text = text;
    return true;
  }

  async upsertBibliographyControl(
    tag: string,
    heading: string,
    entries: string[],
  ): Promise<void> {
    this.bibliographyUpsertCalls += 1;
    this.bibliography = {
      tag,
      heading,
      entries: [...entries],
    };
  }

  async getBibliographyControl(tag: string): Promise<WordBibliographyBlock | null> {
    if (!this.bibliography || this.bibliography.tag !== tag) return null;
    return {
      tag: this.bibliography.tag,
      heading: this.bibliography.heading,
      entries: [...this.bibliography.entries],
    };
  }
}

function makeMockDoc(partial: {
  id: string;
  sha256: string;
  filename: string;
  title: string;
  authors: string[];
  year: number;
  venue: string;
  doi: string;
  executiveSummary: string;
  keyPoints: string[];
  tags: string[];
  createdAt: string;
}): LibraryDocumentFull {
  return {
    ...partial,
    councilId: 'library',
    kind: 'pdf',
    mimeType: 'application/pdf',
    sizeBytes: 102400,
    pageCount: 10,
    wordCount: 4200,
    entities: [],
    collectionIds: [],
    linkedCouncilIds: [],
    hasFile: true,
    uploadedAt: partial.createdAt,
    addedAt: partial.createdAt,
    updatedAt: partial.createdAt,
    status: 'ready',
    chunkCount: 1,
    embeddedChunkCount: 0,
    tableCount: 0,
    metricCount: 0,
    ocrEngine: 'pdfjs-text',
    embeddingModel: 'none',
  };
}

const MOCK_DOCS: LibraryDocumentFull[] = [
  makeMockDoc({
    id: 'doc-wu-2021',
    sha256: 'aaa111',
    filename: 'wu2021.pdf',
    title: 'Sulfide Solid Electrolytes for High-Rate Lithium Batteries',
    authors: ['Jinghua Wu', 'Fudong Han'],
    year: 2021,
    venue: 'Nature Energy',
    doi: '10.1038/s41560-021-00801-0',
    executiveSummary:
      'Sulfide solid electrolytes exhibit 12.4 mS/cm room-temperature ionic conductivity and retain 88% capacity after 500 cycles.',
    keyPoints: [
      'Ionic conductivity reaches 12.4 mS/cm at 25 C.',
      'Capacity retention is 88% after 500 cycles.',
    ],
    tags: ['battery', 'sulfide'],
    createdAt: '2026-12-01T10:00:00Z',
  }),
  makeMockDoc({
    id: 'doc-alvarez-2023',
    sha256: 'bbb222',
    filename: 'alvarez2023.pdf',
    title: 'Interfacial Stability in Garnet Oxide Separators',
    authors: ['Elena Alvarez', 'Marcus Chen', 'Priya Patel'],
    year: 2023,
    venue: 'Joule',
    doi: '10.1016/j.joule.2023.04.011',
    executiveSummary:
      'Thermal annealing improves garnet oxide critical current density to 3.2 mA/cm2 with stable cycling.',
    keyPoints: ['Critical current density reaches 3.2 mA/cm2 after thermal annealing.'],
    tags: ['battery', 'garnet'],
    createdAt: '2026-12-02T10:00:00Z',
  }),
  makeMockDoc({
    id: 'doc-zhao-2024',
    sha256: 'ccc333',
    filename: 'zhao2024.pdf',
    title: 'Polymer-Ceramic Composite Electrolytes at Ambient Pressure',
    authors: ['Lin Zhao'],
    year: 2024,
    venue: 'Science Advances',
    doi: '10.1126/sciadv.adk4210',
    executiveSummary:
      'Composite polymer-ceramic separators operate at 0.2 MPa stack pressure with 1.8 mS/cm conductivity.',
    keyPoints: ['Composite separators operate at 0.2 MPa stack pressure.'],
    tags: ['battery', 'composite'],
    createdAt: '2026-12-03T10:00:00Z',
  }),
];

function makeDetail(doc: LibraryDocumentFull): LibraryDocumentDetailFull {
  return {
    ...doc,
    pages: [],
    tables: [],
    metrics: [],
    chunks: [
      {
        id: `${doc.id}-c1`,
        docId: doc.id,
        docTitle: doc.title,
        chunkIndex: 0,
        pageNumber: 1,
        sectionHeading: 'Results',
        text: doc.executiveSummary,
        tokenEstimate: 30,
        charStart: 0,
        charEnd: doc.executiveSummary.length,
        hasEmbedding: false,
        embeddingDim: 0,
      },
    ],
  };
}

describe('Council MS Word Add-in Bridge & Local Router', () => {
  let server: http.Server;
  let baseUrl = '';

  before(async () => {
    const deps: WordAddinRouterDeps = {
      listDocuments: (filter) => {
        const q = filter?.q?.trim().toLowerCase() ?? '';
        if (!q) return MOCK_DOCS;
        return MOCK_DOCS.filter((doc) =>
          [doc.title, ...doc.authors, doc.venue ?? '', doc.doi ?? '', doc.executiveSummary ?? '']
            .join(' ')
            .toLowerCase()
            .includes(q),
        );
      },
      getDocumentDetail: (docId) => {
        const found = MOCK_DOCS.find((doc) => doc.id === docId);
        return found ? makeDetail(found) : null;
      },
      getSession: () => undefined,
    };

    const app = express();
    app.use(express.json());
    app.use(createWordAddinRouter(deps));

    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  after(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it('enforces loopback-only baseUrl for Word Add-in bridge requests', () => {
    assert.equal(assertLoopbackBaseUrl('http://127.0.0.1:3000/extra'), 'http://127.0.0.1:3000');
    assert.equal(assertLoopbackBaseUrl('http://localhost:3000'), 'http://localhost:3000');
    assert.throws(
      () => assertLoopbackBaseUrl('https://remote.example.com'),
      /only allows loopback baseUrl/i,
    );
  });

  it('searches local Council library and returns all 7 CSL styles', async () => {
    const host = new InMemoryWordHost();
    const bridge = new CouncilWordBridge({ baseUrl, host });
    const res = await bridge.searchLibrary('sulfide');

    assert.equal(res.ok, true);
    assert.equal(res.items.length, 1);
    assert.equal(res.items[0].id, 'doc-wu-2021');
    assert.equal(res.styles.length, 7);
  });

  it('inserts citations, renumbers multi-citations across CSL style switches, and refreshes bibliography without duplicates', async () => {
    const host = new InMemoryWordHost();
    const bridge = new CouncilWordBridge({ baseUrl, host, style: 'apa' });

    const first = await bridge.insertCitation(['doc-wu-2021']);
    assert.equal(first.inlineCitation, '(Wu & Han, 2021)');
    assert.equal(first.bibliography.length, 1);

    const second = await bridge.insertCitation(['doc-zhao-2024', 'doc-alvarez-2023']);
    assert.equal(second.inlineCitation, '(Zhao, 2024; Alvarez et al., 2023)');
    assert.equal(second.bibliography.length, 3);

    const repeated = await bridge.insertCitation(['doc-wu-2021']);
    assert.equal(repeated.inlineCitation, '(Wu & Han, 2021)');
    assert.equal(repeated.bibliography.length, 3);

    const bibAfterApa = await host.getBibliographyControl(COUNCIL_BIBLIOGRAPHY_TAG);
    assert.ok(bibAfterApa);
    assert.equal(bibAfterApa.heading, 'References');
    assert.equal(bibAfterApa.entries.length, 3);
    assert.ok(bibAfterApa.entries[0].startsWith('Alvarez'));
    assert.ok(bibAfterApa.entries[2].startsWith('Zhao'));

    const ieee = await bridge.switchStyle('ieee');
    assert.equal(ieee.updatedControlCount, 3);
    assert.deepEqual(
      host.controls.map((c) => c.text),
      ['[1]', '[2, 3]', '[1]'],
    );
    assert.equal(host.bibliography?.entries.length, 3);
    assert.ok(host.bibliography?.entries[0].startsWith('[1] J. Wu and F. Han'));
    assert.ok(host.bibliography?.entries[1].startsWith('[2] L. Zhao'));

    const nature = await bridge.switchStyle('nature');
    assert.equal(nature.updatedControlCount, 3);
    assert.deepEqual(
      host.controls.map((c) => c.text),
      ['^1', '^2,3', '^1'],
    );

    const vancouver = await bridge.switchStyle('vancouver');
    assert.equal(vancouver.updatedControlCount, 3);
    assert.deepEqual(
      host.controls.map((c) => c.text),
      ['(1)', '(2, 3)', '(1)'],
    );

    const mla = await bridge.switchStyle('mla');
    assert.equal(mla.heading, 'Works Cited');
    assert.deepEqual(
      host.controls.map((c) => c.text),
      ['(Wu and Han)', '(Zhao; Alvarez et al.)', '(Wu and Han)'],
    );

    const refreshedAgain = await bridge.refreshBibliography('harvard');
    assert.equal(refreshedAgain.bibliography.length, 3);
    assert.deepEqual(
      host.controls.map((c) => c.text),
      ['(Wu and Han, 2021)', '(Zhao, 2024; Alvarez et al., 2023)', '(Wu and Han, 2021)'],
    );
  });

  it('audits selected Word paragraphs against NLI claim verifier and Statcheck/GRIM statistical forensics', async () => {
    const host = new InMemoryWordHost();
    const bridge = new CouncilWordBridge({ baseUrl, host, style: 'apa' });

    await bridge.insertCitation(['doc-wu-2021']);
    host.selectedText =
      'Sulfide solid electrolytes exhibit 12.4 mS/cm room-temperature ionic conductivity and retain 88% capacity after 500 cycles. Statistical comparison reported t(28) = 2.15, p = 0.001 with M = 3.17 (N = 10).';

    const report = await bridge.auditSelection();
    assert.equal(report.ok, true);
    assert.ok(report.claimCount >= 1);
    assert.ok(report.checks.length >= 1);
    assert.ok(
      report.checks.some((check) => check.granularVerdict === 'supported'),
      'Claim matching cited library document should resolve as supported via local NLI fast-path',
    );
    assert.ok(
      report.forensics.statcheckResults.length >= 1,
      'Statcheck should detect reported t(28) = 2.15, p = 0.001',
    );
    assert.ok(
      report.forensics.grimResults.length >= 1,
      'GRIM should check M = 3.17 (N = 10)',
    );
    assert.ok(
      report.summary.forensicsErrors >= 1,
      'Inconsistent p-value and impossible GRIM mean should produce forensics errors',
    );
  });

  it('wraps Office.js Word.run via createOfficeWordHostAdapter cleanly', async () => {
    const storedControls: OfficeWordContentControl[] = [];
    let currentSelection = 'Selected empirical paragraph.';

    const makeControl = (initialText = ''): OfficeWordContentControl => {
      const ctrl: OfficeWordContentControl = {
        tag: '',
        title: '',
        text: initialText,
        insertText(text: string) {
          ctrl.text = text;
        },
        load() {},
      };
      storedControls.push(ctrl);
      return ctrl;
    };

    const mockWordGlobal: OfficeWordGlobal = {
      async run(callback) {
        const context = {
          document: {
            contentControls: {
              get items() {
                return storedControls;
              },
              load() {},
              getByTag(tag: string) {
                return {
                  items: storedControls.filter((c) => c.tag === tag),
                  load() {},
                  getByTag() {
                    return this;
                  },
                };
              },
            },
            body: {
              insertParagraph() {
                return {
                  insertContentControl() {
                    return makeControl();
                  },
                };
              },
            },
            getSelection() {
              return {
                text: currentSelection,
                load() {},
                insertContentControl() {
                  return makeControl();
                },
              };
            },
          },
          async sync() {},
        };
        return callback(context);
      },
    };

    const adapter = createOfficeWordHostAdapter(mockWordGlobal);
    assert.equal(await adapter.getSelectedText(), 'Selected empirical paragraph.');

    await adapter.insertCitationControl('council-cite:doc-wu-2021#1', 'Council Citation', '(Wu & Han, 2021)');
    const listed = await adapter.listCitationControls();
    assert.equal(listed.length, 1);
    assert.deepEqual(listed[0].itemIds, ['doc-wu-2021']);

    const updated = await adapter.updateCitationControl('council-cite:doc-wu-2021#1', '[1]');
    assert.equal(updated, true);
    assert.equal((await adapter.listCitationControls())[0].text, '[1]');

    await adapter.upsertBibliographyControl(COUNCIL_BIBLIOGRAPHY_TAG, 'References', ['[1] J. Wu and F. Han.']);
    await adapter.upsertBibliographyControl(COUNCIL_BIBLIOGRAPHY_TAG, 'References', [
      '[1] J. Wu and F. Han.',
      '[2] L. Zhao.',
    ]);
    const bib = await adapter.getBibliographyControl(COUNCIL_BIBLIOGRAPHY_TAG);
    assert.ok(bib);
    assert.equal(bib.heading, 'References');
    assert.equal(bib.entries.length, 2);
    assert.equal(
      storedControls.filter((c) => c.tag === COUNCIL_BIBLIOGRAPHY_TAG).length,
      1,
      'Bibliography content control must be updated in-place without duplication',
    );
  });
});
