import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { clearAllFastCaches } from './fastCache';
import type { EvidenceRecord } from '../src/council/types';
import {
  expandAcademicCitationGraph,
  runAcademicSearchProvider,
  searchCoreApi,
  searchEuropePmc,
  searchSemanticScholar,
} from './academicSearch';

function makeSeedEvidence(overrides: Partial<EvidenceRecord> & { id: string; referencedWorkIds?: string[] }) {
  return {
    provider: 'openalex' as const,
    query: 'solid state batteries',
    url: 'https://openalex.org/W100001',
    title: 'Seed Paper on Solid State Electrolytes',
    rawSnippet: 'Solid state battery electrolyte review.',
    extractedFacts: [],
    retrievedBy: 'scout-1',
    retrievedAt: '2026-12-13T00:00:00.000Z',
    openAlexId: 'W100001',
    citationCount: 250,
    ...overrides,
  };
}

describe('academicSearch expansion', () => {
  beforeEach(() => {
    clearAllFastCaches();
  });

  it('searchSemanticScholar parses /graph/v1/paper/search results with up to 100 limit', async () => {
    let capturedUrl = '';
    const mockFetch: typeof fetch = async (input) => {
      capturedUrl = String(input);
      return new Response(
        JSON.stringify({
          data: [
            {
              paperId: 's2-abc123',
              title: 'Scaling Laws for Neural Retrieval Models',
              abstract: 'We study dense retrieval scaling up to 50M passages.',
              year: 2025,
              venue: 'NeurIPS',
              url: 'https://www.semanticscholar.org/paper/s2-abc123',
              publicationDate: '2025-12-01',
              citationCount: 142,
              isOpenAccess: true,
              openAccessPdf: { url: 'https://arxiv.org/pdf/2501.01234.pdf' },
              authors: [{ name: 'Alice Smith' }, { name: 'Bob Jones' }],
              externalIds: { DOI: '10.1234/neurips.2025.001', ArXiv: '2501.01234' },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const results = await searchSemanticScholar('neural retrieval scaling', 75, undefined, mockFetch);
    assert.ok(capturedUrl.includes('https://api.semanticscholar.org/graph/v1/paper/search'));
    assert.ok(capturedUrl.includes('limit=75'));
    assert.equal(results.length, 1);
    assert.equal(results[0].provider, 'semantic_scholar');
    assert.equal(results[0].doi, '10.1234/neurips.2025.001');
    assert.equal(results[0].arxivId, '2501.01234');
    assert.equal(results[0].url, 'https://arxiv.org/pdf/2501.01234.pdf');
    assert.equal(results[0].citationCount, 142);
    assert.equal(results[0].isOpenAccess, true);

    const viaDispatch = await runAcademicSearchProvider('semantic_scholar', 'neural retrieval', 10, undefined, mockFetch);
    assert.equal(viaDispatch.length, 1);
  });

  it('searchEuropePmc parses Europe PMC REST JSON results and detects retractions', async () => {
    let capturedUrl = '';
    const mockFetch: typeof fetch = async (input) => {
      capturedUrl = String(input);
      return new Response(
        JSON.stringify({
          resultList: {
            result: [
              {
                pmid: '39001234',
                pmcid: 'PMC1122334',
                doi: '10.1056/nejm.2025.0001',
                title: 'CRISPR Base Editing Clinical Outcomes',
                authorString: 'Jane Doe, John Roe',
                pubYear: '2025',
                firstPublicationDate: '2025-06-15',
                journalTitle: 'NEJM',
                citedByCount: 88,
                isOpenAccess: 'Y',
                abstractText: 'A phase 2 trial demonstrating durable base editing efficiency.',
                pubTypeList: { pubType: ['Journal Article', 'Clinical Trial'] },
                fullTextUrlList: {
                  fullTextUrl: [
                    { url: 'https://europepmc.org/articles/PMC1122334?pdf=render', documentStyle: 'pdf', availabilityCode: 'OA' },
                  ],
                },
              },
              {
                pmid: '39009999',
                title: 'Retracted Trial Study',
                pubYear: '2024',
                journalTitle: 'Example Med',
                pubTypeList: { pubType: ['Retracted Publication'] },
              },
            ],
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const results = await searchEuropePmc('CRISPR base editing', 60, undefined, mockFetch);
    assert.ok(capturedUrl.includes('https://www.ebi.ac.uk/europepmc/webservices/rest/search'));
    assert.ok(capturedUrl.includes('pageSize=60'));
    assert.equal(results.length, 2);
    assert.equal(results[0].provider, 'europe_pmc');
    assert.equal(results[0].pmid, '39001234');
    assert.equal(results[0].pmcid, 'PMC1122334');
    assert.equal(results[0].isOpenAccess, true);
    assert.equal(results[0].isRetracted, false);
    assert.equal(results[1].isRetracted, true);
  });

  it('searchCoreApi parses CORE v3 works search results', async () => {
    let capturedUrl = '';
    const mockFetch: typeof fetch = async (input) => {
      capturedUrl = String(input);
      return new Response(
        JSON.stringify({
          results: [
            {
              id: 881122,
              title: 'Open Access Grid-Forming Inverter Control Strategies',
              abstract: 'Grid-forming inverters stabilize low-inertia renewable grids.',
              yearPublished: 2026,
              doi: '10.1109/tpes.2026.9999',
              downloadUrl: 'https://core.ac.uk/download/pdf/881122.pdf',
              authors: [{ name: 'Elena Vance' }],
              journals: [{ title: 'IEEE Transactions on Power Electronics' }],
              citationCount: 31,
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const results = await searchCoreApi('grid forming inverter', 50, undefined, mockFetch);
    assert.ok(capturedUrl.includes('https://api.core.ac.uk/v3/search/works'));
    assert.ok(capturedUrl.includes('limit=50'));
    assert.equal(results.length, 1);
    assert.equal(results[0].provider, 'core');
    assert.equal(results[0].url, 'https://core.ac.uk/download/pdf/881122.pdf');
    assert.equal(results[0].isOpenAccess, true);
    assert.equal(results[0].venue, 'IEEE Transactions on Power Electronics');
  });

  it('expandAcademicCitationGraph performs 2-hop backward/forward + co-citation expansion with 50+ limit', async () => {
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('filter=openalex:') && url.includes('W200001')) {
        return new Response(
          JSON.stringify({
            results: [
              {
                id: 'https://openalex.org/W200001',
                doi: '10.1000/h1-back-1',
                display_name: 'Hop-1 Backward Solid-State Electrolyte Foundation',
                publication_year: 2022,
                cited_by_count: 420,
                is_retracted: false,
                referenced_works: ['https://openalex.org/W300001'],
                open_access: { is_oa: true, oa_url: 'https://example.org/w200001' },
                authorships: [{ author: { display_name: 'K. Researcher' } }],
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.includes('filter=cites:W100001')) {
        return new Response(
          JSON.stringify({
            results: [
              {
                id: 'https://openalex.org/W200010',
                doi: '10.1000/h1-fwd-1',
                display_name: 'Hop-1 Forward Citing Paper A on Sulfide Electrolytes',
                publication_year: 2025,
                cited_by_count: 65,
                is_retracted: false,
                referenced_works: ['https://openalex.org/W100001', 'https://openalex.org/W400099'],
                open_access: { is_oa: true, oa_url: 'https://example.org/w200010' },
              },
              {
                id: 'https://openalex.org/W200011',
                doi: '10.1000/h1-fwd-2',
                display_name: 'Hop-1 Forward Citing Paper B on Sulfide Electrolytes',
                publication_year: 2026,
                cited_by_count: 40,
                is_retracted: false,
                referenced_works: ['https://openalex.org/W100001', 'https://openalex.org/W400099'],
                open_access: { is_oa: true, oa_url: 'https://example.org/w200011' },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.includes('filter=openalex:') && (url.includes('W400099') || url.includes('W300001'))) {
        return new Response(
          JSON.stringify({
            results: [
              {
                id: 'https://openalex.org/W400099',
                doi: '10.1000/cocited-99',
                display_name: 'Frequently Co-Cited Sulfide Interface Benchmark',
                publication_year: 2024,
                cited_by_count: 310,
                is_retracted: false,
                open_access: { is_oa: true, oa_url: 'https://example.org/w400099' },
              },
              {
                id: 'https://openalex.org/W300001',
                doi: '10.1000/h2-back-1',
                display_name: 'Hop-2 Deep Reference on Ionic Conductivity',
                publication_year: 2020,
                cited_by_count: 500,
                is_retracted: false,
                open_access: { is_oa: false, oa_url: 'https://example.org/w300001' },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (url.includes('filter=cites:W200')) {
        return new Response(
          JSON.stringify({
            results: [
              {
                id: 'https://openalex.org/W500001',
                doi: '10.1000/h2-fwd-1',
                display_name: 'Hop-2 Forward Followup Study on Solid-State Electrolytes',
                publication_year: 2026,
                cited_by_count: 25,
                is_retracted: false,
                open_access: { is_oa: true, oa_url: 'https://example.org/w500001' },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      return new Response(JSON.stringify({ results: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    const res = await expandAcademicCitationGraph({
      seedEvidence: [
        makeSeedEvidence({
          id: 'ev-1',
          openAlexId: 'W100001',
          referencedWorkIds: ['W200001'],
        }),
      ],
      queryTerms: ['sulfide', 'electrolyte', 'conductivity'],
      existingUrls: new Set<string>(),
      existingDois: new Set<string>(),
      maxHops: 2,
      includeCoCitations: true,
      fetchImpl: mockFetch,
    });

    assert.equal(res.seedsCrawled, 1);
    assert.ok(res.expanded.length >= 5);
    assert.ok(res.backwardCount >= 2);
    assert.ok(res.forwardCount >= 2);
    assert.ok(res.hop2Count >= 2);
    assert.ok(res.coCitationCount >= 1);
    assert.ok(res.expanded.some((p) => p.openAlexId === 'W400099' && p.citationHop === 2));
    assert.ok(res.expanded.some((p) => p.openAlexId === 'W300001' && p.citationHop === 2));
    assert.ok(res.expanded.some((p) => p.openAlexId === 'W500001' && p.citationHop === 2));
  });
});
