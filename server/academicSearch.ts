import {
  reconstructOpenAlexAbstract,
  normalizeDoi,
  normalizeOpenAlexId,
  parseArxivAtomXml,
  deduplicateAcademicPapers,
  scoreAcademicCandidate,
  type AcademicPaperResult,
  type AcademicProviderId,
} from '../src/council/academicGraph';
import type { EvidenceRecord } from '../src/council/types';
import {
  ACADEMIC_METADATA_SWR_MS,
  ACADEMIC_METADATA_TTL_MS,
  ACADEMIC_NEGATIVE_TTL_MS,
  academicMetadataDiskCache,
  academicSearchDiskCache,
  oaFullTextDiskCache,
} from './fastCache';
import type { TwoTierCache } from './engine/unifiedCache';

const fetchImplIds = new WeakMap<typeof fetch, number>();
let nextFetchImplId = 1;

function getFetchImplTag(fetchImpl: typeof fetch): number {
  if (fetchImpl === fetch) return 0;
  let id = fetchImplIds.get(fetchImpl);
  if (id === undefined) {
    id = nextFetchImplId++;
    fetchImplIds.set(fetchImpl, id);
  }
  return id;
}

async function cachedAcademicSearch<T>(
  provider: string,
  cleanQuery: string,
  limit: number,
  fetchImpl: typeof fetch,
  fetcher: (upstreamSignal: AbortSignal) => Promise<T[]>,
  bypassCache = false,
  signal?: AbortSignal,
): Promise<T[]> {
  const key = `${provider}:${getFetchImplTag(fetchImpl)}:${limit}:${cleanQuery.toLowerCase().replace(/\s+/g, ' ')}`;
  const res = await academicSearchDiskCache.singleflight(key, (upstreamSignal) => fetcher(upstreamSignal), {
    signal,
    bypassCache,
    shouldCache: (items) => Array.isArray(items) && items.length > 0,
  });
  return res.value as T[];
}

export function getPoliteUserAgent(): string {
  const email = process.env.COUNCIL_CONTACT_EMAIL?.trim();
  return email ? `CouncilDeepResearch/3.0 (mailto:${email})` : 'CouncilDeepResearch/3.0';
}

async function fetchWithTimeoutRaw(
  url: string,
  timeoutMs: number,
  signal?: AbortSignal,
  headers?: Record<string, string>,
  fetchImpl: typeof fetch = fetch,
): Promise<Response | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onParentAbort = () => controller.abort();
  signal?.addEventListener('abort', onParentAbort, { once: true });
  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        'User-Agent': getPoliteUserAgent(),
        ...headers,
      },
    });
    return res.ok ? res : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onParentAbort);
  }
}

type FetchJsonStatusResult<T> =
  | { ok: true; status: number; data: T }
  | { ok: false; status: number; notFound: boolean };

async function fetchJsonWithStatus<T>(
  url: string,
  timeoutMs: number,
  signal?: AbortSignal,
  headers?: Record<string, string>,
  fetchImpl: typeof fetch = fetch,
): Promise<FetchJsonStatusResult<T>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onParentAbort = () => controller.abort();
  signal?.addEventListener('abort', onParentAbort, { once: true });
  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        'User-Agent': getPoliteUserAgent(),
        Accept: 'application/json',
        ...headers,
      },
    });
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        notFound: res.status === 404 || res.status === 410,
      };
    }
    try {
      const data = (await res.json()) as T;
      return { ok: true, status: res.status, data };
    } catch {
      return { ok: false, status: res.status, notFound: false };
    }
  } catch {
    return { ok: false, status: 0, notFound: false };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onParentAbort);
  }
}

async function fetchJsonWithTimeout<T>(
  url: string,
  timeoutMs: number,
  signal?: AbortSignal,
  headers?: Record<string, string>,
  fetchImpl: typeof fetch = fetch,
): Promise<T | null> {
  const res = await fetchWithTimeoutRaw(
    url,
    timeoutMs,
    signal,
    { Accept: 'application/json', ...headers },
    fetchImpl,
  );
  if (!res) return null;
  try {
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

async function fetchTextWithTimeout(
  url: string,
  timeoutMs: number,
  signal?: AbortSignal,
  accept = 'application/atom+xml,application/xml,text/xml',
  fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
  const res = await fetchWithTimeoutRaw(url, timeoutMs, signal, { Accept: accept }, fetchImpl);
  if (!res) return null;
  try {
    return await res.text();
  } catch {
    return null;
  }
}

interface OpenAlexWork {
  id?: string;
  doi?: string;
  display_name?: string;
  title?: string;
  publication_year?: number;
  publication_date?: string;
  cited_by_count?: number;
  is_retracted?: boolean;
  abstract_inverted_index?: Record<string, number[]> | null;
  referenced_works?: string[];
  related_works?: string[];
  open_access?: {
    is_oa?: boolean;
    oa_url?: string | null;
  };
  primary_location?: {
    landing_page_url?: string | null;
    pdf_url?: string | null;
    source?: {
      display_name?: string | null;
    } | null;
  } | null;
  authorships?: Array<{
    author?: {
      display_name?: string | null;
    } | null;
  }>;
}

function mapOpenAlexWorkToPaper(
  work: OpenAlexWork,
  relation: 'seed' | 'reference' | 'cited_by' | 'related' = 'seed',
  citationHop = 0,
  citedFromEvidenceId?: string,
): AcademicPaperResult | null {
  const title = (work.display_name || work.title || '').trim();
  if (!title || title.length < 4) return null;

  const doi = normalizeDoi(work.doi);
  const openAlexId = normalizeOpenAlexId(work.id);
  const oaUrl = work.open_access?.oa_url || work.primary_location?.pdf_url || work.primary_location?.landing_page_url;
  const url =
    (oaUrl && /^https?:\/\//i.test(oaUrl) ? oaUrl : undefined) ||
    (doi ? `https://doi.org/${doi}` : undefined) ||
    (openAlexId ? `https://openalex.org/${openAlexId}` : '');
  if (!url) return null;

  const authors = (work.authorships ?? [])
    .map((a) => a.author?.display_name?.trim())
    .filter((n): n is string => Boolean(n))
    .slice(0, 8);

  const venue = work.primary_location?.source?.display_name?.trim() || undefined;
  const abstract =
    reconstructOpenAlexAbstract(work.abstract_inverted_index, 1500) ||
    `${title}${venue ? ` (${venue}${work.publication_year ? `, ${work.publication_year}` : ''})` : ''}. Indexed in OpenAlex with ${work.cited_by_count ?? 0} citations.`;

  const referencedWorkIds = (work.referenced_works ?? [])
    .map((rw) => normalizeOpenAlexId(rw))
    .filter((id): id is string => Boolean(id))
    .slice(0, 16);

  const relatedWorkIds = (work.related_works ?? [])
    .map((rw) => normalizeOpenAlexId(rw))
    .filter((id): id is string => Boolean(id))
    .slice(0, 12);

  return {
    provider: 'openalex',
    title,
    url,
    abstract,
    authors,
    venue,
    publicationYear: work.publication_year,
    publishedDate: work.publication_date || (work.publication_year ? String(work.publication_year) : undefined),
    doi,
    citationCount: work.cited_by_count ?? 0,
    openAlexId,
    isOpenAccess: Boolean(work.open_access?.is_oa),
    isRetracted: Boolean(work.is_retracted),
    referencedWorkIds,
    relatedWorkIds,
    citationHop,
    citationRelation: relation,
    citedFromEvidenceId,
  };
}

export async function searchOpenAlex(
  query: string,
  maxResults = 6,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
  bypassCache = false,
): Promise<AcademicPaperResult[]> {
  const cleanQuery = query.trim().slice(0, 220);
  if (!cleanQuery) return [];
  const limit = Math.min(100, Math.max(1, Math.floor(maxResults)));
  return cachedAcademicSearch(
    'openalex',
    cleanQuery,
    limit,
    fetchImpl,
    async (upstreamSignal) => {
      const params = new URLSearchParams({
        search: cleanQuery,
        'per-page': String(limit),
        filter: 'is_retracted:false',
        select:
          'id,doi,display_name,publication_year,publication_date,cited_by_count,is_retracted,abstract_inverted_index,referenced_works,related_works,open_access,primary_location,authorships',
      });
      const data = await fetchJsonWithTimeout<{ results?: OpenAlexWork[] }>(
        `https://api.openalex.org/works?${params.toString()}`,
        9_500,
        upstreamSignal,
        undefined,
        fetchImpl,
      );
      if (!data?.results) return [];
      return data.results
        .map((w) => mapOpenAlexWorkToPaper(w, 'seed', 0))
        .filter((p): p is AcademicPaperResult => Boolean(p))
        .slice(0, limit);
    },
    bypassCache,
    signal,
  );
}

export async function searchArxiv(
  query: string,
  maxResults = 6,
  signal?: AbortSignal,
  bypassCache = false,
): Promise<AcademicPaperResult[]> {
  const cleanQuery = query
    .replace(/[^\w\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);
  if (!cleanQuery) return [];
  const limit = Math.min(100, Math.max(1, Math.floor(maxResults)));
  return cachedAcademicSearch(
    'arxiv',
    cleanQuery,
    limit,
    fetch,
    async (upstreamSignal) => {
      const params = new URLSearchParams({
        search_query: `all:${cleanQuery}`,
        start: '0',
        max_results: String(limit),
        sortBy: 'relevance',
        sortOrder: 'descending',
      });
      const xml = await fetchTextWithTimeout(
        `https://export.arxiv.org/api/query?${params.toString()}`,
        9_500,
        upstreamSignal,
      );
      if (!xml) return [];
      return parseArxivAtomXml(xml, limit);
    },
    bypassCache,
    signal,
  );
}

export async function searchPubMed(
  query: string,
  maxResults = 6,
  signal?: AbortSignal,
  bypassCache = false,
): Promise<AcademicPaperResult[]> {
  const cleanQuery = query.trim().slice(0, 200);
  if (!cleanQuery) return [];
  const limit = Math.min(100, Math.max(1, Math.floor(maxResults)));
  return cachedAcademicSearch(
    'pubmed',
    cleanQuery,
    limit,
    fetch,
    async (upstreamSignal) => {
      const searchParams = new URLSearchParams({
        db: 'pubmed',
        term: cleanQuery,
        retmax: String(limit),
        retmode: 'json',
        sort: 'relevance',
      });
      const searchData = await fetchJsonWithTimeout<{ esearchresult?: { idlist?: string[] } }>(
        `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?${searchParams.toString()}`,
        8_500,
        upstreamSignal,
      );
      const ids = (searchData?.esearchresult?.idlist ?? []).slice(0, limit);
      if (ids.length === 0) return [];

      const summaryParams = new URLSearchParams({
        db: 'pubmed',
        id: ids.join(','),
        retmode: 'json',
      });
      const [summaryData, efetchXml] = await Promise.all([
        fetchJsonWithTimeout<{
          result?: Record<
            string,
            {
              uid?: string;
              title?: string;
              pubdate?: string;
              fulljournalname?: string;
              source?: string;
              authors?: Array<{ name?: string }>;
              articleids?: Array<{ idtype?: string; value?: string }>;
              pubtype?: string[];
            }
          >;
        }>(
          `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?${summaryParams.toString()}`,
          8_500,
          upstreamSignal,
        ),
        fetchTextWithTimeout(
          `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pubmed&id=${ids.join(',')}&retmode=xml`,
          7_500,
          upstreamSignal,
        ).catch(() => null),
      ]);

      const abstractByPmid = new Map<string, string>();
      if (efetchXml) {
        const articles = efetchXml.match(/<PubmedArticle\b[^>]*>[\s\S]*?<\/PubmedArticle>/gi) ?? [];
        for (const art of articles) {
          const pmid = art.match(/<PMID[^>]*>(\d+)<\/PMID>/i)?.[1];
          const absParts = Array.from(art.matchAll(/<AbstractText[^>]*>([\s\S]*?)<\/AbstractText>/gi))
            .map((m) => m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim())
            .filter(Boolean);
          if (pmid && absParts.length > 0) {
            abstractByPmid.set(pmid, absParts.join(' ').slice(0, 1500));
          }
        }
      }

      const results: AcademicPaperResult[] = [];
      for (const pmid of ids) {
        const item = summaryData?.result?.[pmid];
        if (!item?.title) continue;
        const title = item.title.replace(/<[^>]+>/g, '').replace(/\.$/, '').trim();
        const doiRaw = item.articleids?.find((a) => a.idtype === 'doi')?.value;
        const doi = normalizeDoi(doiRaw);
        const authors = (item.authors ?? [])
          .map((a) => a.name?.trim())
          .filter((n): n is string => Boolean(n))
          .slice(0, 8);
        const yearMatch = (item.pubdate ?? '').match(/\b(19|20)\d{2}\b/);
        const publicationYear = yearMatch ? Number(yearMatch[0]) : undefined;
        const venue = item.fulljournalname || item.source || 'PubMed';
        const isRetracted = (item.pubtype ?? []).some((t) => /retracted/i.test(t)) || /\bretracted\b/i.test(title);
        const abstract =
          abstractByPmid.get(pmid) ||
          `${title}. Published in ${venue}${publicationYear ? ` (${publicationYear})` : ''}. Indexed in PubMed (PMID: ${pmid}).`;

        results.push({
          provider: 'pubmed',
          title,
          url: `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`,
          abstract,
          authors,
          venue,
          publicationYear,
          publishedDate: item.pubdate,
          doi,
          pmid,
          isOpenAccess: false,
          isRetracted,
          citationHop: 0,
          citationRelation: 'seed',
        });
      }

      return results;
    },
    bypassCache,
    signal,
  );
}

export async function searchCrossref(
  query: string,
  maxResults = 6,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
  bypassCache = false,
): Promise<AcademicPaperResult[]> {
  const cleanQuery = query.trim().slice(0, 200);
  if (!cleanQuery) return [];
  const limit = Math.min(100, Math.max(1, Math.floor(maxResults)));
  return cachedAcademicSearch(
    'crossref',
    cleanQuery,
    limit,
    fetchImpl,
    async (upstreamSignal) => {
      const params = new URLSearchParams({
        query: cleanQuery,
        rows: String(limit),
        select: 'DOI,title,author,container-title,published,is-referenced-by-count,abstract,URL,update-to,reference',
      });
      const data = await fetchJsonWithTimeout<{
        message?: {
          items?: Array<{
            DOI?: string;
            title?: string[];
            author?: Array<{ given?: string; family?: string; name?: string }>;
            'container-title'?: string[];
            published?: { 'date-parts'?: number[][] };
            'is-referenced-by-count'?: number;
            abstract?: string;
            URL?: string;
            'update-to'?: Array<{ type?: string; label?: string }>;
            reference?: Array<{ DOI?: string; 'article-title'?: string; year?: string }>;
          }>;
        };
      }>(`https://api.crossref.org/works?${params.toString()}`, 9_000, upstreamSignal, undefined, fetchImpl);

      const items = data?.message?.items ?? [];
      const results: AcademicPaperResult[] = [];

      for (const item of items) {
        const title = (item.title?.[0] ?? '').replace(/<[^>]+>/g, '').trim();
        const doi = normalizeDoi(item.DOI);
        if (!title || !doi) continue;

        const authors = (item.author ?? [])
          .map((a) => (a.name ? a.name : `${a.given ?? ''} ${a.family ?? ''}`).trim())
          .filter(Boolean)
          .slice(0, 8);
        const venue = item['container-title']?.[0]?.trim();
        const dateParts = item.published?.['date-parts']?.[0];
        const publicationYear = dateParts?.[0];
        const publishedDate = dateParts
          ? dateParts.map((n, i) => (i === 0 ? String(n) : String(n).padStart(2, '0'))).join('-')
          : undefined;
        const isRetracted =
          (item['update-to'] ?? []).some((u) => /retract/i.test(`${u.type ?? ''} ${u.label ?? ''}`)) ||
          /\bretracted\b/i.test(title);
        const cleanedAbstract = item.abstract
          ? item.abstract.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 1500)
          : `${title}${venue ? ` — ${venue}` : ''}${publicationYear ? ` (${publicationYear})` : ''}. Verified DOI: ${doi} (${item['is-referenced-by-count'] ?? 0} citations).`;

        const referencedDois = Array.from(
          new Set(
            (item.reference ?? [])
              .map((ref) => normalizeDoi(ref.DOI))
              .filter((d): d is string => Boolean(d)),
          ),
        ).slice(0, 40);

        results.push({
          provider: 'crossref',
          title,
          url: item.URL || `https://doi.org/${doi}`,
          abstract: cleanedAbstract,
          authors,
          venue,
          publicationYear,
          publishedDate,
          doi,
          citationCount: item['is-referenced-by-count'] ?? 0,
          isOpenAccess: false,
          isRetracted,
          referencedDois: referencedDois.length > 0 ? referencedDois : undefined,
          citationHop: 0,
          citationRelation: 'seed',
        });
      }

      return results.slice(0, limit);
    },
    bypassCache,
    signal,
  );
}

export type ExtendedAcademicProviderId =
  | AcademicProviderId
  | 'semantic_scholar'
  | 'europe_pmc'
  | 'core';

export interface ExtendedAcademicPaperResult extends Omit<AcademicPaperResult, 'provider'> {
  provider: ExtendedAcademicProviderId;
  semanticScholarId?: string;
  pmcid?: string;
  coCitationCount?: number;
}

export async function searchSemanticScholar(
  query: string,
  maxResults = 20,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
  bypassCache = false,
): Promise<ExtendedAcademicPaperResult[]> {
  const cleanQuery = query.trim().slice(0, 220);
  if (!cleanQuery) return [];
  const limit = Math.min(100, Math.max(1, Math.floor(maxResults)));
  return cachedAcademicSearch(
    'semantic_scholar',
    cleanQuery,
    limit,
    fetchImpl,
    async (upstreamSignal) => {
      const fields =
        'paperId,title,abstract,year,venue,authors,citationCount,isOpenAccess,openAccessPdf,externalIds,url,publicationDate';
      const params = new URLSearchParams({
        query: cleanQuery,
        limit: String(limit),
        fields,
      });
      const headers: Record<string, string> = {};
      if (process.env.SEMANTIC_SCHOLAR_API_KEY?.trim()) {
        headers['x-api-key'] = process.env.SEMANTIC_SCHOLAR_API_KEY.trim();
      }
      const data = await fetchJsonWithTimeout<{
        data?: Array<{
          paperId?: string;
          title?: string;
          abstract?: string | null;
          year?: number | null;
          venue?: string | null;
          url?: string | null;
          publicationDate?: string | null;
          citationCount?: number | null;
          isOpenAccess?: boolean | null;
          openAccessPdf?: { url?: string | null } | null;
          authors?: Array<{ name?: string | null }>;
          externalIds?: {
            DOI?: string;
            ArXiv?: string;
            PubMed?: string;
            PubMedCentral?: string;
          };
        }>;
      }>(
        `https://api.semanticscholar.org/graph/v1/paper/search?${params.toString()}`,
        9_500,
        upstreamSignal,
        headers,
        fetchImpl,
      );

      const items = data?.data ?? [];
      const results: ExtendedAcademicPaperResult[] = [];
      for (const item of items) {
        const title = (item.title ?? '').trim();
        if (!title || title.length < 4) continue;
        const doi = normalizeDoi(item.externalIds?.DOI);
        const arxivId = normalizeArxivId(item.externalIds?.ArXiv);
        const pmid = item.externalIds?.PubMed?.trim() || undefined;
        const pmcid = item.externalIds?.PubMedCentral?.trim() || undefined;
        const oaPdf =
          item.openAccessPdf?.url && /^https?:\/\//i.test(item.openAccessPdf.url)
            ? item.openAccessPdf.url
            : undefined;
        const url =
          oaPdf ||
          (item.url && /^https?:\/\//i.test(item.url) ? item.url : undefined) ||
          (doi ? `https://doi.org/${doi}` : undefined) ||
          (item.paperId ? `https://www.semanticscholar.org/paper/${item.paperId}` : '');
        if (!url) continue;

        const authors = (item.authors ?? [])
          .map((a) => a.name?.trim())
          .filter((n): n is string => Boolean(n))
          .slice(0, 8);
        const venue = item.venue?.trim() || undefined;
        const publicationYear = typeof item.year === 'number' ? item.year : undefined;
        const citationCount = typeof item.citationCount === 'number' ? item.citationCount : 0;
        const abstract =
          item.abstract?.replace(/\s+/g, ' ').trim().slice(0, 1500) ||
          `${title}${venue ? ` (${venue}${publicationYear ? `, ${publicationYear}` : ''})` : ''}. Indexed in Semantic Scholar with ${citationCount} citations.`;

        results.push({
          provider: 'semantic_scholar',
          title,
          url,
          abstract,
          authors,
          venue,
          publicationYear,
          publishedDate: item.publicationDate || (publicationYear ? String(publicationYear) : undefined),
          doi,
          arxivId,
          pmid,
          pmcid,
          semanticScholarId: item.paperId,
          citationCount,
          isOpenAccess: Boolean(item.isOpenAccess || oaPdf),
          isRetracted: /\bretracted\b/i.test(title),
          citationHop: 0,
          citationRelation: 'seed',
        });
      }

      return results.slice(0, limit);
    },
    bypassCache,
    signal,
  );
}

export async function searchEuropePmc(
  query: string,
  maxResults = 20,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
  bypassCache = false,
): Promise<ExtendedAcademicPaperResult[]> {
  const cleanQuery = query.trim().slice(0, 220);
  if (!cleanQuery) return [];
  const limit = Math.min(100, Math.max(1, Math.floor(maxResults)));
  return cachedAcademicSearch(
    'europe_pmc',
    cleanQuery,
    limit,
    fetchImpl,
    async (upstreamSignal) => {
      const params = new URLSearchParams({
        query: cleanQuery,
        format: 'json',
        resultType: 'core',
        pageSize: String(limit),
      });
      const data = await fetchJsonWithTimeout<{
        resultList?: {
          result?: Array<{
            id?: string;
            pmid?: string;
            pmcid?: string;
            doi?: string;
            title?: string;
            authorString?: string;
            pubYear?: string;
            firstPublicationDate?: string;
            journalTitle?: string;
            citedByCount?: number;
            isOpenAccess?: string;
            abstractText?: string;
            pubTypeList?: { pubType?: string[] };
            fullTextUrlList?: {
              fullTextUrl?: Array<{ url?: string; documentStyle?: string; availabilityCode?: string }>;
            };
          }>;
        };
      }>(
        `https://www.ebi.ac.uk/europepmc/webservices/rest/search?${params.toString()}`,
        9_500,
        upstreamSignal,
        undefined,
        fetchImpl,
      );

      const items = data?.resultList?.result ?? [];
      const results: ExtendedAcademicPaperResult[] = [];
      for (const item of items) {
        const title = (item.title ?? '').replace(/<[^>]+>/g, '').replace(/\.$/, '').trim();
        if (!title || title.length < 4) continue;
        const doi = normalizeDoi(item.doi);
        const pmid = item.pmid?.trim() || undefined;
        const pmcid = item.pmcid?.trim() || undefined;
        const oaUrl = (item.fullTextUrlList?.fullTextUrl ?? []).find(
          (u) => u.url && /^https?:\/\//i.test(u.url) && (u.availabilityCode === 'OA' || u.documentStyle === 'pdf'),
        )?.url;
        const url =
          oaUrl ||
          (pmcid ? `https://europepmc.org/article/PMC/${pmcid.replace(/^PMC/i, '')}` : undefined) ||
          (pmid ? `https://pubmed.ncbi.nlm.nih.gov/${pmid}/` : undefined) ||
          (doi ? `https://doi.org/${doi}` : '');
        if (!url) continue;

        const authors = item.authorString
          ? item.authorString
              .split(/,\s*/)
              .map((a) => a.trim())
              .filter(Boolean)
              .slice(0, 8)
          : [];
        const publicationYear = item.pubYear ? Number(item.pubYear) || undefined : undefined;
        const venue = item.journalTitle?.trim() || 'Europe PMC';
        const pubTypes = item.pubTypeList?.pubType ?? [];
        const isRetracted =
          pubTypes.some((t) => /retracted/i.test(t)) || /\bretracted\b/i.test(title);
        const abstract = item.abstractText
          ? item.abstractText.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 1500)
          : `${title}. Published in ${venue}${publicationYear ? ` (${publicationYear})` : ''}. Indexed in Europe PMC.`;

        results.push({
          provider: 'europe_pmc',
          title,
          url,
          abstract,
          authors,
          venue,
          publicationYear,
          publishedDate: item.firstPublicationDate || item.pubYear,
          doi,
          pmid,
          pmcid,
          citationCount: typeof item.citedByCount === 'number' ? item.citedByCount : 0,
          isOpenAccess: item.isOpenAccess === 'Y' || Boolean(oaUrl),
          isRetracted,
          citationHop: 0,
          citationRelation: 'seed',
        });
      }

      return results.slice(0, limit);
    },
    bypassCache,
    signal,
  );
}

export async function searchCoreApi(
  query: string,
  maxResults = 20,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
  bypassCache = false,
): Promise<ExtendedAcademicPaperResult[]> {
  const cleanQuery = query.trim().slice(0, 220);
  if (!cleanQuery) return [];
  const limit = Math.min(100, Math.max(1, Math.floor(maxResults)));
  return cachedAcademicSearch(
    'core',
    cleanQuery,
    limit,
    fetchImpl,
    async (upstreamSignal) => {
      const params = new URLSearchParams({
        q: cleanQuery,
        limit: String(limit),
      });
      const headers: Record<string, string> = {};
      if (process.env.CORE_API_KEY?.trim()) {
        headers.Authorization = `Bearer ${process.env.CORE_API_KEY.trim()}`;
      }
      const data = await fetchJsonWithTimeout<{
        results?: Array<{
          id?: number | string;
          title?: string;
          abstract?: string | null;
          yearPublished?: number | null;
          publishedDate?: string | null;
          doi?: string | null;
          downloadUrl?: string | null;
          sourceFulltextUrls?: string[] | null;
          links?: Array<{ type?: string; url?: string }>;
          authors?: Array<{ name?: string | null }>;
          journals?: Array<{ title?: string | null }>;
          publisher?: string | null;
          citationCount?: number | null;
        }>;
      }>(
        `https://api.core.ac.uk/v3/search/works?${params.toString()}`,
        9_500,
        upstreamSignal,
        headers,
        fetchImpl,
      );

      const items = data?.results ?? [];
      const results: ExtendedAcademicPaperResult[] = [];
      for (const item of items) {
        const title = (item.title ?? '').replace(/\s+/g, ' ').trim();
        if (!title || title.length < 4) continue;
        const doi = normalizeDoi(item.doi);
        const downloadUrl =
          item.downloadUrl && /^https?:\/\//i.test(item.downloadUrl) ? item.downloadUrl : undefined;
        const fulltextUrl = (item.sourceFulltextUrls ?? []).find((u) => /^https?:\/\//i.test(u));
        const displayLink = (item.links ?? []).find((l) => l.url && /^https?:\/\//i.test(l.url))?.url;
        const url =
          downloadUrl ||
          fulltextUrl ||
          displayLink ||
          (doi ? `https://doi.org/${doi}` : undefined) ||
          (item.id !== undefined ? `https://core.ac.uk/works/${item.id}` : '');
        if (!url) continue;

        const authors = (item.authors ?? [])
          .map((a) => a.name?.trim())
          .filter((n): n is string => Boolean(n))
          .slice(0, 8);
        const publicationYear = typeof item.yearPublished === 'number' ? item.yearPublished : undefined;
        const venue = item.journals?.[0]?.title?.trim() || item.publisher?.trim() || 'CORE Open Access';
        const abstract =
          item.abstract?.replace(/\s+/g, ' ').trim().slice(0, 1500) ||
          `${title}${venue ? ` — ${venue}` : ''}${publicationYear ? ` (${publicationYear})` : ''}. Open-access work indexed in CORE.`;

        results.push({
          provider: 'core',
          title,
          url,
          abstract,
          authors,
          venue,
          publicationYear,
          publishedDate: item.publishedDate || (publicationYear ? String(publicationYear) : undefined),
          doi,
          citationCount: typeof item.citationCount === 'number' ? item.citationCount : 0,
          isOpenAccess: Boolean(downloadUrl || fulltextUrl),
          isRetracted: /\bretracted\b/i.test(title),
          citationHop: 0,
          citationRelation: 'seed',
        });
      }

      return results.slice(0, limit);
    },
    bypassCache,
    signal,
  );
}

export async function runAcademicSearchProvider(
  provider: ExtendedAcademicProviderId,
  query: string,
  maxResults = 6,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
  bypassCache = false,
): Promise<AcademicPaperResult[]> {
  switch (provider) {
    case 'openalex':
      return searchOpenAlex(query, maxResults, signal, fetchImpl, bypassCache);
    case 'arxiv':
      return searchArxiv(query, maxResults, signal, bypassCache);
    case 'pubmed':
      return searchPubMed(query, maxResults, signal, bypassCache);
    case 'crossref':
      return searchCrossref(query, maxResults, signal, fetchImpl, bypassCache);
    case 'semantic_scholar':
      return (await searchSemanticScholar(query, maxResults, signal, fetchImpl, bypassCache)) as unknown as AcademicPaperResult[];
    case 'europe_pmc':
      return (await searchEuropePmc(query, maxResults, signal, fetchImpl, bypassCache)) as unknown as AcademicPaperResult[];
    case 'core':
      return (await searchCoreApi(query, maxResults, signal, fetchImpl, bypassCache)) as unknown as AcademicPaperResult[];
  }
}

export async function expandAcademicCitationGraph(params: {
  seedEvidence: Array<EvidenceRecord & { referencedWorkIds?: string[] }>;
  queryTerms: string[];
  existingUrls: Set<string>;
  existingDois: Set<string>;
  maxExpandedPapers?: number;
  maxHops?: 1 | 2;
  includeCoCitations?: boolean;
  maxSeeds?: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}): Promise<{
  expanded: AcademicPaperResult[];
  seedsCrawled: number;
  backwardCount: number;
  forwardCount: number;
  coCitationCount: number;
  hop2Count: number;
}> {
  const {
    seedEvidence,
    queryTerms,
    existingUrls,
    existingDois,
    maxExpandedPapers = 50,
    maxHops = 2,
    includeCoCitations = true,
    maxSeeds = 10,
    signal,
    fetchImpl = fetch,
  } = params;

  const openAlexSeeds = seedEvidence
    .filter((ev) => Boolean(ev.openAlexId) && !ev.isRetracted)
    .sort((a, b) => (b.citationCount ?? 0) - (a.citationCount ?? 0))
    .slice(0, Math.max(1, maxSeeds));

  if (openAlexSeeds.length === 0 || signal?.aborted) {
    return {
      expanded: [],
      seedsCrawled: 0,
      backwardCount: 0,
      forwardCount: 0,
      coCitationCount: 0,
      hop2Count: 0,
    };
  }

  const seedOpenAlexIds = new Set(openAlexSeeds.map((s) => s.openAlexId!));
  const selectFields =
    'id,doi,display_name,publication_year,publication_date,cited_by_count,is_retracted,abstract_inverted_index,referenced_works,related_works,open_access,primary_location,authorships';

  const fetchOpenAlexBatchByIds = async (
    idToOrigin: Map<string, string>,
    relation: 'reference' | 'cited_by',
    hop: number,
  ): Promise<AcademicPaperResult[]> => {
    const ids = Array.from(idToOrigin.keys());
    if (ids.length === 0 || signal?.aborted) return [];
    const batchSize = 50;
    const batches: string[][] = [];
    for (let i = 0; i < ids.length; i += batchSize) {
      batches.push(ids.slice(i, i + batchSize));
    }
    const results = await Promise.all(
      batches.map(async (batch) => {
        if (signal?.aborted) return [] as AcademicPaperResult[];
        const idFilter = batch.join('|');
        const url = `https://api.openalex.org/works?filter=openalex:${encodeURIComponent(idFilter)},is_retracted:false&per-page=${batch.length}&sort=cited_by_count:desc&select=${selectFields}`;
        const data = await fetchJsonWithTimeout<{ results?: OpenAlexWork[] }>(
          url,
          9_500,
          signal,
          undefined,
          fetchImpl,
        );
        if (!data?.results) return [];
        return data.results
          .map((w) => {
            const oid = normalizeOpenAlexId(w.id);
            return mapOpenAlexWorkToPaper(w, relation, hop, oid ? idToOrigin.get(oid) : openAlexSeeds[0].id);
          })
          .filter((p): p is AcademicPaperResult => Boolean(p));
      }),
    );
    return results.flat();
  };

  const hop1BackwardMap = new Map<string, string>();
  const backwardRefFreq = new Map<string, number>();
  for (const seed of openAlexSeeds) {
    for (const refId of (seed.referencedWorkIds ?? []).slice(0, 12)) {
      if (seedOpenAlexIds.has(refId)) continue;
      backwardRefFreq.set(refId, (backwardRefFreq.get(refId) ?? 0) + 1);
      if (!hop1BackwardMap.has(refId) && hop1BackwardMap.size < 60) {
        hop1BackwardMap.set(refId, seed.id);
      }
    }
  }

  const hop1BackwardPromise = fetchOpenAlexBatchByIds(hop1BackwardMap, 'reference', 1);

  const forwardPerSeed = Math.min(25, Math.max(8, Math.ceil(maxExpandedPapers / 3)));
  const hop1ForwardPromises = openAlexSeeds.slice(0, 6).map(async (seed) => {
    if (signal?.aborted) return [] as AcademicPaperResult[];
    const url = `https://api.openalex.org/works?filter=cites:${encodeURIComponent(seed.openAlexId!)},is_retracted:false&per-page=${forwardPerSeed}&sort=publication_year:desc,cited_by_count:desc&select=${selectFields}`;
    const data = await fetchJsonWithTimeout<{ results?: OpenAlexWork[] }>(
      url,
      9_000,
      signal,
      undefined,
      fetchImpl,
    );
    if (!data?.results) return [];
    return data.results
      .map((w) => mapOpenAlexWorkToPaper(w, 'cited_by', 1, seed.id))
      .filter((p): p is AcademicPaperResult => Boolean(p));
  });

  const [hop1BackwardPapers, ...hop1ForwardBatches] = await Promise.all([
    hop1BackwardPromise,
    ...hop1ForwardPromises,
  ]);
  const hop1ForwardPapers = hop1ForwardBatches.flat();
  const hop1All = deduplicateAcademicPapers([...hop1BackwardPapers, ...hop1ForwardPapers]);

  const seenOpenAlexIds = new Set<string>(seedOpenAlexIds);
  for (const p of hop1All) {
    if (p.openAlexId) seenOpenAlexIds.add(p.openAlexId);
  }

  const coCitationFreq = new Map<string, number>();
  for (const [refId, freq] of backwardRefFreq.entries()) {
    if (freq >= 2) {
      coCitationFreq.set(refId, (coCitationFreq.get(refId) ?? 0) + freq);
    }
  }

  const hop2Papers: AcademicPaperResult[] = [];
  const coCitedWorkIds = new Set<string>();

  if (maxHops >= 2 && !signal?.aborted && hop1All.length > 0) {
    const rankedHop1 = [...hop1All]
      .filter((p) => Boolean(p.openAlexId) && !p.isRetracted)
      .sort((a, b) => scoreAcademicCandidate(b, queryTerms) - scoreAcademicCandidate(a, queryTerms));

    const hop2Seeds = rankedHop1.slice(0, 8);
    const hop2BackwardMap = new Map<string, string>();

    const citingRefCounts = new Map<string, { count: number; fromId: string }>();
    for (const citing of hop1ForwardPapers) {
      for (const refId of citing.referencedWorkIds ?? []) {
        if (seenOpenAlexIds.has(refId)) continue;
        const prev = citingRefCounts.get(refId);
        if (prev) {
          prev.count += 1;
        } else {
          citingRefCounts.set(refId, { count: 1, fromId: citing.citedFromEvidenceId ?? openAlexSeeds[0].id });
        }
      }
    }

    if (includeCoCitations) {
      const topCoCited = Array.from(citingRefCounts.entries())
        .filter(([, meta]) => meta.count >= 2)
        .sort((a, b) => b[1].count - a[1].count)
        .slice(0, 35);
      for (const [workId, meta] of topCoCited) {
        coCitationFreq.set(workId, (coCitationFreq.get(workId) ?? 0) + meta.count);
        coCitedWorkIds.add(workId);
        hop2BackwardMap.set(workId, meta.fromId);
      }
    }

    for (const h1 of hop2Seeds) {
      for (const refId of (h1.referencedWorkIds ?? []).slice(0, 6)) {
        if (seenOpenAlexIds.has(refId) || hop2BackwardMap.has(refId)) continue;
        if (hop2BackwardMap.size >= 60) break;
        hop2BackwardMap.set(refId, h1.citedFromEvidenceId ?? openAlexSeeds[0].id);
      }
    }

    const hop2BackwardPromise = fetchOpenAlexBatchByIds(hop2BackwardMap, 'reference', 2);

    const hop2ForwardPromises = hop2Seeds.slice(0, 4).map(async (h1) => {
      if (signal?.aborted || !h1.openAlexId) return [] as AcademicPaperResult[];
      const url = `https://api.openalex.org/works?filter=cites:${encodeURIComponent(h1.openAlexId)},is_retracted:false&per-page=12&sort=cited_by_count:desc&select=${selectFields}`;
      const data = await fetchJsonWithTimeout<{ results?: OpenAlexWork[] }>(
        url,
        9_000,
        signal,
        undefined,
        fetchImpl,
      );
      if (!data?.results) return [];
      return data.results
        .map((w) => mapOpenAlexWorkToPaper(w, 'cited_by', 2, h1.citedFromEvidenceId ?? openAlexSeeds[0].id))
        .filter((p): p is AcademicPaperResult => Boolean(p));
    });

    const [hop2Backward, ...hop2ForwardBatches] = await Promise.all([
      hop2BackwardPromise,
      ...hop2ForwardPromises,
    ]);
    hop2Papers.push(...hop2Backward, ...hop2ForwardBatches.flat());
  }

  const merged = deduplicateAcademicPapers([...hop1All, ...hop2Papers]).filter((p) => {
    if (p.isRetracted) return false;
    const normUrl = p.url.trim().toLowerCase();
    if (existingUrls.has(normUrl)) return false;
    if (p.doi && existingDois.has(p.doi.toLowerCase())) return false;
    if (p.openAlexId && seedOpenAlexIds.has(p.openAlexId)) return false;
    return true;
  });

  const scoreWithCoCitation = (p: AcademicPaperResult) => {
    const base = scoreAcademicCandidate(p, queryTerms);
    const coFreq = p.openAlexId ? coCitationFreq.get(p.openAlexId) ?? 0 : 0;
    const coBonus = coFreq > 0 ? Math.min(18, coFreq * 4.5) : 0;
    return base + coBonus;
  };

  merged.sort((a, b) => scoreWithCoCitation(b) - scoreWithCoCitation(a));
  const top = merged.slice(0, Math.max(1, maxExpandedPapers));

  return {
    expanded: top,
    seedsCrawled: openAlexSeeds.length,
    backwardCount: top.filter((p) => p.citationRelation === 'reference').length,
    forwardCount: top.filter((p) => p.citationRelation === 'cited_by').length,
    coCitationCount: top.filter((p) => p.openAlexId && (coCitedWorkIds.has(p.openAlexId) || (coCitationFreq.get(p.openAlexId) ?? 0) >= 2)).length,
    hop2Count: top.filter((p) => p.citationHop === 2).length,
  };
}

export interface CrossrefDoiLookupResult {
  found: boolean;
  doi: string;
  title?: string;
  authors?: string[];
  citationCount?: number;
  venue?: string;
  publicationYear?: number;
  abstract?: string;
  url?: string;
  isRetracted?: boolean;
  referencedDois?: string[];
}

/**
 * Resolves DOI metadata via Crossref with two-tier L1+L2 caching, singleflight coalescing,
 * 7d TTL + 24h SWR for valid works, and 1h negative caching ONLY for HTTP 404/410 unresolvable DOIs
 * (transient 5xx / timeout / network errors are NEVER negatively cached).
 */
export async function lookupCrossrefDoiMetadata(
  doi: string,
  options?: {
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
    cache?: TwoTierCache<unknown>;
    bypassCache?: boolean;
  },
): Promise<CrossrefDoiLookupResult | null> {
  const cleanDoi = normalizeDoi(doi);
  if (!cleanDoi) return null;
  const cache = options?.cache ?? academicMetadataDiskCache;
  const fetchImpl = options?.fetchImpl ?? fetch;
  const key = options?.cache
    ? `crossref:${cleanDoi.toLowerCase()}`
    : `crossref:${getFetchImplTag(fetchImpl)}:${cleanDoi.toLowerCase()}`;

  const sf = await cache.singleflight(
    key,
    async (upstreamSignal) => {
      const resp = await fetchJsonWithStatus<{
        message?: {
          title?: string[];
          author?: Array<{ given?: string; family?: string; name?: string }>;
          abstract?: string;
          URL?: string;
          'is-referenced-by-count'?: number;
          'container-title'?: string[];
          published?: { 'date-parts'?: number[][] };
          'update-to'?: Array<{ type?: string; label?: string }>;
          reference?: Array<{ DOI?: string; 'article-title'?: string; year?: string }>;
        };
      }>(
        `https://api.crossref.org/works/${encodeURIComponent(cleanDoi)}`,
        5_500,
        upstreamSignal,
        undefined,
        fetchImpl,
      );

      if (!resp.ok) {
        if (resp.notFound) {
          return { found: false, doi: cleanDoi } satisfies CrossrefDoiLookupResult;
        }
        return null;
      }

      const msg = resp.data?.message;
      if (!msg) {
        return { found: false, doi: cleanDoi } satisfies CrossrefDoiLookupResult;
      }

      const retracted = (msg['update-to'] ?? []).some((u) =>
        /retract/i.test(`${u.type ?? ''} ${u.label ?? ''}`),
      );
      const referencedDois = Array.from(
        new Set(
          (msg.reference ?? [])
            .map((ref) => normalizeDoi(ref.DOI))
            .filter((d): d is string => Boolean(d)),
        ),
      ).slice(0, 40);
      const authors = (msg.author ?? [])
        .map((a) => (a.name ? a.name : `${a.given ?? ''} ${a.family ?? ''}`).trim())
        .filter(Boolean)
        .slice(0, 10);
      const title = (msg.title?.[0] ?? '').replace(/<[^>]+>/g, '').trim() || undefined;
      const abstract = msg.abstract
        ? msg.abstract.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 1500)
        : undefined;

      return {
        found: true,
        doi: cleanDoi,
        ...(title ? { title } : {}),
        ...(authors.length > 0 ? { authors } : {}),
        ...(abstract ? { abstract } : {}),
        ...(msg.URL ? { url: msg.URL } : {}),
        ...(typeof msg['is-referenced-by-count'] === 'number'
          ? { citationCount: msg['is-referenced-by-count'] }
          : {}),
        ...(msg['container-title']?.[0] ? { venue: msg['container-title'][0] } : {}),
        ...(msg.published?.['date-parts']?.[0]?.[0]
          ? { publicationYear: msg.published['date-parts'][0][0] }
          : {}),
        ...(referencedDois.length > 0 ? { referencedDois } : {}),
        isRetracted: retracted,
      } satisfies CrossrefDoiLookupResult;
    },
    {
      signal: options?.signal,
      bypassCache: options?.bypassCache,
      ttlMs: ACADEMIC_METADATA_TTL_MS,
      swrMs: ACADEMIC_METADATA_SWR_MS,
      negativeTtlMs: ACADEMIC_NEGATIVE_TTL_MS,
      shouldCache: (v) => v !== null,
      isNegativeValue: (v) => v !== null && !(v as CrossrefDoiLookupResult).found,
    },
  );

  return (sf.value as CrossrefDoiLookupResult | null) ?? null;
}

export async function verifyEvidenceDoisViaCrossref(
  records: EvidenceRecord[],
  signal?: AbortSignal,
  maxChecks = 8,
): Promise<{ checked: number; retractedFound: number }> {
  const candidates = records
    .filter((r) => Boolean(r.doi) && (!r.venue || r.citationCount === undefined || r.isRetracted === undefined))
    .slice(0, maxChecks);

  if (candidates.length === 0 || signal?.aborted) {
    return { checked: 0, retractedFound: 0 };
  }

  let checked = 0;
  let retractedFound = 0;

  await Promise.all(
    candidates.map(async (rec) => {
      if (!rec.doi || signal?.aborted) return;
      const meta = await lookupCrossrefDoiMetadata(rec.doi, { signal });
      if (!meta || !meta.found) return;
      checked += 1;
      if (typeof meta.citationCount === 'number') {
        rec.citationCount = Math.max(rec.citationCount ?? 0, meta.citationCount);
      }
      if (!rec.venue && meta.venue) {
        rec.venue = meta.venue;
      }
      if (!rec.publicationYear && meta.publicationYear) {
        rec.publicationYear = meta.publicationYear;
      }
      if (meta.isRetracted) {
        rec.isRetracted = true;
        retractedFound += 1;
      }
    }),
  );

  return { checked, retractedFound };
}

export interface ResolvedAcademicMetadata {
  title?: string;
  authors?: string[];
  year?: number;
  venue?: string;
  abstract?: string;
  doi?: string;
  arxivId?: string;
  pmid?: string;
  pmcid?: string;
  landingUrl?: string;
}

export interface OpenAccessFullTextResolution {
  source: 'arxiv' | 'europepmc' | 'unpaywall' | 'semanticscholar' | 'openalex' | 'direct';
  pdfUrl?: string;
  htmlUrl?: string;
  landingUrl?: string;
  jatsXml?: string;
  fullTextMarkdown?: string;
  metadata?: ResolvedAcademicMetadata;
}

export function normalizeArxivId(raw: string | undefined | null): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  const urlMatch = trimmed.match(/arxiv\.org\/(?:abs|pdf|html)\/([^\s?#]+?)(?:\.pdf)?$/i);
  const candidate = (urlMatch ? urlMatch[1] : trimmed).replace(/^arxiv:\s*/i, '').trim();
  if (/^\d{4}\.\d{4,5}(?:v\d+)?$/i.test(candidate) || /^[a-z-]+\/\d{7}(?:v\d+)?$/i.test(candidate)) {
    return candidate;
  }
  return undefined;
}

export function resolveArxivFullTextUrls(arxivId: string): {
  arxivId: string;
  pdfUrl: string;
  htmlUrl: string;
  absUrl: string;
} {
  const cleanId = normalizeArxivId(arxivId) ?? arxivId.replace(/^arxiv:\s*/i, '').trim();
  return {
    arxivId: cleanId,
    pdfUrl: `https://arxiv.org/pdf/${encodeURIComponent(cleanId)}.pdf`,
    htmlUrl: `https://arxiv.org/html/${encodeURIComponent(cleanId)}`,
    absUrl: `https://arxiv.org/abs/${encodeURIComponent(cleanId)}`,
  };
}

export async function fetchArxivMetadataById(
  arxivId: string,
  signal?: AbortSignal,
): Promise<ResolvedAcademicMetadata | null> {
  const cleanId = normalizeArxivId(arxivId);
  if (!cleanId) return null;
  const sf = await academicMetadataDiskCache.singleflight(
    `arxiv-meta:${cleanId.toLowerCase()}`,
    async (upstreamSignal) => {
      const xml = await fetchTextWithTimeout(
        `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(cleanId)}`,
        9_000,
        upstreamSignal,
      );
      if (!xml) return null;
      const paper = parseArxivAtomXml(xml, 1)[0];
      if (!paper) return null;
      return {
        title: paper.title,
        authors: paper.authors,
        year: paper.publicationYear,
        venue: paper.venue ?? 'arXiv',
        abstract: paper.abstract,
        doi: paper.doi,
        arxivId: cleanId,
        landingUrl: `https://arxiv.org/abs/${cleanId}`,
      };
    },
    { signal, shouldCache: (v) => v !== null },
  );
  return sf.value as ResolvedAcademicMetadata | null;
}

export async function resolveUnpaywallOpenAccess(
  doi: string,
  signal?: AbortSignal,
): Promise<{
  pdfUrl?: string;
  landingUrl?: string;
  isOa: boolean;
  metadata?: ResolvedAcademicMetadata;
} | null> {
  const cleanDoi = normalizeDoi(doi);
  if (!cleanDoi) return null;
  type UnpaywallCached = {
    found: boolean;
    pdfUrl?: string;
    landingUrl?: string;
    isOa: boolean;
    metadata?: ResolvedAcademicMetadata;
  };
  const sf = await academicMetadataDiskCache.singleflight(
    `unpaywall:${cleanDoi.toLowerCase()}`,
    async (upstreamSignal) => {
      const email = process.env.COUNCIL_CONTACT_EMAIL?.trim() || 'unpaywall@council-research.org';
      const resp = await fetchJsonWithStatus<{
        is_oa?: boolean;
        title?: string;
        year?: number;
        journal_name?: string;
        doi_url?: string;
        z_authors?: Array<{ given?: string; family?: string; name?: string }>;
        best_oa_location?: { url_for_pdf?: string | null; url?: string | null; url_for_landing_page?: string | null } | null;
        oa_locations?: Array<{ url_for_pdf?: string | null; url?: string | null }>;
      }>(
        `https://api.unpaywall.org/v2/${encodeURIComponent(cleanDoi)}?email=${encodeURIComponent(email)}`,
        8_500,
        upstreamSignal,
      );
      if (!resp.ok) {
        return resp.notFound ? ({ found: false, isOa: false } satisfies UnpaywallCached) : null;
      }
      const data = resp.data;
      if (!data) return null;

      const pdfUrl =
        data.best_oa_location?.url_for_pdf ||
        (data.oa_locations ?? []).find((loc) => Boolean(loc.url_for_pdf))?.url_for_pdf ||
        undefined;
      const landingUrl =
        data.best_oa_location?.url_for_landing_page ||
        data.best_oa_location?.url ||
        data.doi_url ||
        `https://doi.org/${cleanDoi}`;

      const authors = (data.z_authors ?? [])
        .map((a) => (a.name ? a.name : `${a.given ?? ''} ${a.family ?? ''}`).trim())
        .filter(Boolean)
        .slice(0, 12);

      return {
        found: true,
        pdfUrl: pdfUrl && /^https?:\/\//i.test(pdfUrl) ? pdfUrl : undefined,
        landingUrl,
        isOa: Boolean(data.is_oa),
        metadata: {
          title: data.title?.trim(),
          authors: authors.length > 0 ? authors : undefined,
          year: typeof data.year === 'number' ? data.year : undefined,
          venue: data.journal_name?.trim() || undefined,
          doi: cleanDoi,
          landingUrl,
        },
      } satisfies UnpaywallCached;
    },
    {
      signal,
      shouldCache: (v) => v !== null,
      isNegativeValue: (v) => v !== null && !(v as UnpaywallCached).found,
    },
  );
  const val = sf.value as UnpaywallCached | null;
  if (!val || !val.found) return null;
  return {
    pdfUrl: val.pdfUrl,
    landingUrl: val.landingUrl,
    isOa: val.isOa,
    metadata: val.metadata,
  };
}

export function parseJatsXmlToMarkdown(jatsXml: string): {
  title?: string;
  abstract?: string;
  markdown: string;
} {
  const decodeEntities = (s: string) =>
    s
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, "'")
      .replace(/&nbsp;/g, ' ');

  const stripTags = (s: string) =>
    decodeEntities(s.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());

  const titleMatch = jatsXml.match(/<article-title\b[^>]*>([\s\S]*?)<\/article-title>/i);
  const title = titleMatch ? stripTags(titleMatch[1]) : undefined;

  const absMatch = jatsXml.match(/<abstract\b[^>]*>([\s\S]*?)<\/abstract>/i);
  const abstract = absMatch ? stripTags(absMatch[1]) : undefined;

  const bodyMatch = jatsXml.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
  const bodyXml = bodyMatch ? bodyMatch[1] : '';

  const sections: string[] = [];
  if (title) sections.push(`# ${title}`);
  if (abstract) sections.push(`## Abstract\n\n${abstract}`);

  if (bodyXml) {
    const secMatches = Array.from(bodyXml.matchAll(/<sec\b[^>]*>([\s\S]*?)<\/sec>/gi));
    if (secMatches.length > 0) {
      for (const sm of secMatches) {
        const inner = sm[1];
        const secTitleMatch = inner.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
        const secTitle = secTitleMatch ? stripTags(secTitleMatch[1]) : '';
        const paragraphs = Array.from(inner.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi))
          .map((pm) => stripTags(pm[1]))
          .filter((p) => p.length > 10);
        if (paragraphs.length > 0) {
          sections.push(`${secTitle ? `## ${secTitle}\n\n` : ''}${paragraphs.join('\n\n')}`);
        }
      }
    } else {
      const paragraphs = Array.from(bodyXml.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi))
        .map((pm) => stripTags(pm[1]))
        .filter((p) => p.length > 10);
      if (paragraphs.length > 0) {
        sections.push(paragraphs.join('\n\n'));
      }
    }
  }

  return {
    title,
    abstract,
    markdown: sections.join('\n\n').trim(),
  };
}

export async function fetchEuropePmcFullTextXml(
  params: { doi?: string; pmid?: string; pmcid?: string },
  signal?: AbortSignal,
): Promise<{
  pmcid: string;
  jatsXml: string;
  markdown: string;
  metadata?: ResolvedAcademicMetadata;
} | null> {
  const key = `epmc-xml:${(params.pmcid ?? '').trim().toUpperCase()}:${(params.pmid ?? '').trim()}:${(normalizeDoi(params.doi) ?? '').toLowerCase()}`;
  const sf = await oaFullTextDiskCache.singleflight(
    key,
    async (upstreamSignal) => {
      let pmcid = params.pmcid?.trim().toUpperCase();
      let meta: ResolvedAcademicMetadata | undefined;

      if (!pmcid) {
        const query = params.pmid
          ? `EXT_ID:${params.pmid.trim()} AND SRC:MED`
          : params.doi
            ? `DOI:"${normalizeDoi(params.doi) ?? params.doi.trim()}"`
            : '';
        if (!query) return null;

        const searchData = await fetchJsonWithTimeout<{
          resultList?: {
            result?: Array<{
              pmcid?: string;
              pmid?: string;
              doi?: string;
              title?: string;
              authorString?: string;
              pubYear?: string;
              journalTitle?: string;
              isOpenAccess?: string;
              abstractText?: string;
            }>;
          };
        }>(
          `https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=${encodeURIComponent(query)}&format=json&resultType=core&pageSize=1`,
          8_500,
          upstreamSignal,
        );

        const hit = searchData?.resultList?.result?.[0];
        if (!hit) return null;
        meta = {
          title: hit.title?.replace(/<[^>]+>/g, '').trim(),
          authors: hit.authorString
            ? hit.authorString.split(/,\s*/).map((a) => a.trim()).filter(Boolean).slice(0, 12)
            : undefined,
          year: hit.pubYear ? Number(hit.pubYear) || undefined : undefined,
          venue: hit.journalTitle?.trim(),
          abstract: hit.abstractText?.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
          doi: normalizeDoi(hit.doi) ?? params.doi,
          pmid: hit.pmid ?? params.pmid,
          pmcid: hit.pmcid,
          landingUrl: hit.pmcid
            ? `https://europepmc.org/article/PMC/${hit.pmcid.replace(/^PMC/i, '')}`
            : hit.pmid
              ? `https://pubmed.ncbi.nlm.nih.gov/${hit.pmid}/`
              : undefined,
        };
        if (!hit.pmcid) return null;
        pmcid = hit.pmcid.toUpperCase();
      }

      const normalizedPmcid = pmcid.startsWith('PMC') ? pmcid : `PMC${pmcid}`;
      const jatsXml = await fetchTextWithTimeout(
        `https://www.ebi.ac.uk/europepmc/webservices/rest/${encodeURIComponent(normalizedPmcid)}/fullTextXML`,
        10_000,
        upstreamSignal,
        'application/xml,text/xml',
      );
      if (!jatsXml || !/<article\b/i.test(jatsXml)) return null;

      const parsed = parseJatsXmlToMarkdown(jatsXml);
      if (parsed.markdown.length < 100) return null;

      return {
        pmcid: normalizedPmcid,
        jatsXml,
        markdown: parsed.markdown,
        metadata: {
          ...meta,
          title: meta?.title || parsed.title,
          abstract: meta?.abstract || parsed.abstract,
          pmcid: normalizedPmcid,
        },
      };
    },
    { signal, shouldCache: (v) => v !== null },
  );
  return sf.value as {
    pmcid: string;
    jatsXml: string;
    markdown: string;
    metadata?: ResolvedAcademicMetadata;
  } | null;
}

export async function resolveSemanticScholarPaper(
  identifier: string,
  signal?: AbortSignal,
): Promise<{
  pdfUrl?: string;
  landingUrl?: string;
  metadata: ResolvedAcademicMetadata;
} | null> {
  const cleanId = identifier.trim();
  if (!cleanId) return null;
  type S2Cached = {
    found: boolean;
    pdfUrl?: string;
    landingUrl?: string;
    metadata?: ResolvedAcademicMetadata;
  };
  const sf = await academicMetadataDiskCache.singleflight(
    `s2-paper:${cleanId.toLowerCase()}`,
    async (upstreamSignal) => {
      const fields = 'title,abstract,year,venue,authors,externalIds,openAccessPdf,url';
      const headers: Record<string, string> = {};
      if (process.env.SEMANTIC_SCHOLAR_API_KEY?.trim()) {
        headers['x-api-key'] = process.env.SEMANTIC_SCHOLAR_API_KEY.trim();
      }
      const resp = await fetchJsonWithStatus<{
        title?: string;
        abstract?: string;
        year?: number;
        venue?: string;
        url?: string;
        authors?: Array<{ name?: string }>;
        externalIds?: { DOI?: string; ArXiv?: string; PubMed?: string; PubMedCentral?: string };
        openAccessPdf?: { url?: string | null } | null;
      }>(
        `https://api.semanticscholar.org/graph/v1/paper/${encodeURIComponent(cleanId)}?fields=${fields}`,
        8_500,
        upstreamSignal,
        headers,
      );
      if (!resp.ok) {
        return resp.notFound ? ({ found: false } satisfies S2Cached) : null;
      }
      const data = resp.data;
      if (!data || !data.title) return null;

      const pdfUrl =
        data.openAccessPdf?.url && /^https?:\/\//i.test(data.openAccessPdf.url)
          ? data.openAccessPdf.url
          : undefined;

      return {
        found: true,
        pdfUrl,
        landingUrl: data.url,
        metadata: {
          title: data.title.trim(),
          authors: (data.authors ?? [])
            .map((a) => a.name?.trim())
            .filter((n): n is string => Boolean(n))
            .slice(0, 12),
          year: typeof data.year === 'number' ? data.year : undefined,
          venue: data.venue?.trim() || undefined,
          abstract: data.abstract?.trim() || undefined,
          doi: normalizeDoi(data.externalIds?.DOI),
          arxivId: normalizeArxivId(data.externalIds?.ArXiv),
          pmid: data.externalIds?.PubMed,
          pmcid: data.externalIds?.PubMedCentral,
          landingUrl: data.url,
        },
      } satisfies S2Cached;
    },
    {
      signal,
      shouldCache: (v) => v !== null,
      isNegativeValue: (v) => v !== null && !(v as S2Cached).found,
    },
  );
  const val = sf.value as S2Cached | null;
  if (!val || !val.found || !val.metadata) return null;
  return {
    pdfUrl: val.pdfUrl,
    landingUrl: val.landingUrl,
    metadata: val.metadata,
  };
}

export const OPENALEX_GRAPH_SELECT_FIELDS =
  'id,doi,display_name,publication_year,publication_date,cited_by_count,is_retracted,abstract_inverted_index,referenced_works,related_works,open_access,primary_location,authorships';

export async function fetchOpenAlexWorkByIdentifier(
  identifier: string,
  options?: {
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
    bypassCache?: boolean;
  },
): Promise<AcademicPaperResult | null> {
  const fetchImpl = options?.fetchImpl ?? fetch;
  const cleanDoi = normalizeDoi(identifier);
  const cleanOa = normalizeOpenAlexId(identifier);
  const pathSegment = cleanDoi
    ? `https://doi.org/${encodeURIComponent(cleanDoi)}`
    : cleanOa
      ? cleanOa
      : '';
  if (!pathSegment) return null;
  const url = `https://api.openalex.org/works/${pathSegment}?select=${OPENALEX_GRAPH_SELECT_FIELDS}`;
  const data = await fetchJsonWithTimeout<OpenAlexWork>(
    url,
    9_000,
    options?.signal,
    undefined,
    fetchImpl,
  );
  if (!data) return null;
  return mapOpenAlexWorkToPaper(data, 'seed', 0);
}

export async function fetchOpenAlexWorksByIds(
  openAlexIds: string[],
  options?: {
    relation?: 'seed' | 'reference' | 'cited_by' | 'related';
    hop?: number;
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
  },
): Promise<AcademicPaperResult[]> {
  const fetchImpl = options?.fetchImpl ?? fetch;
  const relation = options?.relation ?? 'reference';
  const hop = options?.hop ?? 1;
  const uniqueIds = Array.from(
    new Set(openAlexIds.map((id) => normalizeOpenAlexId(id)).filter((id): id is string => Boolean(id))),
  );
  if (uniqueIds.length === 0 || options?.signal?.aborted) return [];
  const batchSize = 50;
  const results: AcademicPaperResult[] = [];
  for (let i = 0; i < uniqueIds.length; i += batchSize) {
    if (options?.signal?.aborted) break;
    const batch = uniqueIds.slice(i, i + batchSize);
    const idFilter = batch.join('|');
    const url = `https://api.openalex.org/works?filter=openalex:${encodeURIComponent(idFilter)},is_retracted:false&per-page=${batch.length}&sort=cited_by_count:desc&select=${OPENALEX_GRAPH_SELECT_FIELDS}`;
    const data = await fetchJsonWithTimeout<{ results?: OpenAlexWork[] }>(
      url,
      9_500,
      options?.signal,
      undefined,
      fetchImpl,
    );
    if (!data?.results) continue;
    for (const w of data.results) {
      const mapped = mapOpenAlexWorkToPaper(w, relation, hop);
      if (mapped) results.push(mapped);
    }
  }
  return results;
}

export async function fetchOpenAlexCitingWorks(
  openAlexId: string,
  options?: {
    limit?: number;
    hop?: number;
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
  },
): Promise<AcademicPaperResult[]> {
  const cleanId = normalizeOpenAlexId(openAlexId);
  if (!cleanId || options?.signal?.aborted) return [];
  const fetchImpl = options?.fetchImpl ?? fetch;
  const limit = Math.min(50, Math.max(1, Math.floor(options?.limit ?? 15)));
  const hop = options?.hop ?? 1;
  const url = `https://api.openalex.org/works?filter=cites:${encodeURIComponent(cleanId)},is_retracted:false&per-page=${limit}&sort=publication_year:desc,cited_by_count:desc&select=${OPENALEX_GRAPH_SELECT_FIELDS}`;
  const data = await fetchJsonWithTimeout<{ results?: OpenAlexWork[] }>(
    url,
    9_000,
    options?.signal,
    undefined,
    fetchImpl,
  );
  if (!data?.results) return [];
  return data.results
    .map((w) => mapOpenAlexWorkToPaper(w, 'cited_by', hop))
    .filter((p): p is AcademicPaperResult => Boolean(p));
}

export async function resolveOpenAccessFullText(
  params: { doi?: string; arxivId?: string; pmid?: string; url?: string },
  signal?: AbortSignal,
): Promise<OpenAccessFullTextResolution | null> {
  const cleanDoi = normalizeDoi(params.doi);
  const cleanArxiv = normalizeArxivId(params.arxivId);
  const cleanPmid = params.pmid?.replace(/^pmid:\s*/i, '').trim();
  const cacheKey = `oa-ft:${cleanArxiv ?? ''}:${cleanDoi ?? ''}:${cleanPmid ?? ''}:${params.url ?? ''}`;

  const sf = await oaFullTextDiskCache.singleflight(
    cacheKey,
    async (upstreamSignal) => {
      if (cleanArxiv) {
        const urls = resolveArxivFullTextUrls(cleanArxiv);
        const meta = await fetchArxivMetadataById(cleanArxiv, upstreamSignal);
        return {
          source: 'arxiv',
          pdfUrl: urls.pdfUrl,
          htmlUrl: urls.htmlUrl,
          landingUrl: urls.absUrl,
          metadata: meta ?? { arxivId: cleanArxiv, landingUrl: urls.absUrl },
        };
      }

      if (cleanPmid || cleanDoi) {
        const epmc = await fetchEuropePmcFullTextXml(
          { doi: cleanDoi, pmid: cleanPmid },
          upstreamSignal,
        );
        if (epmc) {
          return {
            source: 'europepmc',
            jatsXml: epmc.jatsXml,
            fullTextMarkdown: epmc.markdown,
            landingUrl: epmc.metadata?.landingUrl,
            metadata: epmc.metadata,
          };
        }
      }

      let mergedMeta: ResolvedAcademicMetadata = {
        doi: cleanDoi,
        pmid: cleanPmid,
      };
      if (cleanDoi) {
        const upw = await resolveUnpaywallOpenAccess(cleanDoi, upstreamSignal);
        if (upw?.metadata) {
          mergedMeta = { ...mergedMeta, ...upw.metadata };
        }
        if (upw?.pdfUrl) {
          return {
            source: 'unpaywall',
            pdfUrl: upw.pdfUrl,
            landingUrl: upw.landingUrl,
            metadata: mergedMeta,
          };
        }
      }

      const s2Id = cleanDoi
        ? `DOI:${cleanDoi}`
        : cleanPmid
          ? `PMID:${cleanPmid}`
          : undefined;
      if (s2Id) {
        const s2 = await resolveSemanticScholarPaper(s2Id, upstreamSignal);
        if (s2) {
          mergedMeta = { ...mergedMeta, ...s2.metadata };
          if (s2.metadata.arxivId && !s2.pdfUrl) {
            const ax = resolveArxivFullTextUrls(s2.metadata.arxivId);
            return {
              source: 'arxiv',
              pdfUrl: ax.pdfUrl,
              htmlUrl: ax.htmlUrl,
              landingUrl: ax.absUrl,
              metadata: mergedMeta,
            };
          }
          if (s2.pdfUrl) {
            return {
              source: 'semanticscholar',
              pdfUrl: s2.pdfUrl,
              landingUrl: s2.landingUrl,
              metadata: mergedMeta,
            };
          }
        }
      }

      if (cleanDoi) {
        const oaWork = await fetchJsonWithTimeout<OpenAlexWork>(
          `https://api.openalex.org/works/https://doi.org/${encodeURIComponent(cleanDoi)}`,
          8_000,
          upstreamSignal,
        );
        if (oaWork) {
          const mapped = mapOpenAlexWorkToPaper(oaWork, 'seed', 0);
          const pdfUrl =
            oaWork.primary_location?.pdf_url ||
            (oaWork.open_access?.oa_url && /\.pdf(?:$|[?#])/i.test(oaWork.open_access.oa_url)
              ? oaWork.open_access.oa_url
              : undefined);
          if (mapped) {
            mergedMeta = {
              ...mergedMeta,
              title: mergedMeta.title || mapped.title,
              authors: mergedMeta.authors?.length ? mergedMeta.authors : mapped.authors,
              year: mergedMeta.year ?? mapped.publicationYear,
              venue: mergedMeta.venue || mapped.venue,
              abstract: mergedMeta.abstract || mapped.abstract,
              doi: cleanDoi,
              landingUrl: mapped.url,
            };
          }
          if (pdfUrl && /^https?:\/\//i.test(pdfUrl)) {
            return {
              source: 'openalex',
              pdfUrl,
              landingUrl: mergedMeta.landingUrl,
              metadata: mergedMeta,
            };
          }
        }
      }

      if (mergedMeta.title || mergedMeta.abstract) {
        return {
          source: 'direct',
          landingUrl: mergedMeta.landingUrl || params.url,
          metadata: mergedMeta,
        };
      }
      return null;
    },
    { signal, shouldCache: (v) => v !== null },
  );
  return sf.value as OpenAccessFullTextResolution | null;
}
