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

const POLITE_USER_AGENT = 'CouncilDeepResearch/3.0 (mailto:research@council.local)';

async function fetchJsonWithTimeout<T>(
  url: string,
  timeoutMs: number,
  signal?: AbortSignal,
  headers?: Record<string, string>,
): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onParentAbort = () => controller.abort();
  signal?.addEventListener('abort', onParentAbort, { once: true });

  try {
    const res = await fetch(url, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        'User-Agent': POLITE_USER_AGENT,
        Accept: 'application/json',
        ...headers,
      },
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onParentAbort);
  }
}

async function fetchTextWithTimeout(
  url: string,
  timeoutMs: number,
  signal?: AbortSignal,
  accept = 'application/atom+xml,application/xml,text/xml',
): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onParentAbort = () => controller.abort();
  signal?.addEventListener('abort', onParentAbort, { once: true });

  try {
    const res = await fetch(url, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        'User-Agent': POLITE_USER_AGENT,
        Accept: accept,
      },
    });
    if (!res.ok) return null;
    return await res.text();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onParentAbort);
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
  relation: 'seed' | 'reference' | 'cited_by' = 'seed',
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
    citationHop,
    citationRelation: relation,
    citedFromEvidenceId,
  };
}

/**
 * 1. OpenAlex REST API (250M+ scholarly works, free polite pool, zero API key required).
 */
export async function searchOpenAlex(
  query: string,
  maxResults = 6,
  signal?: AbortSignal,
): Promise<AcademicPaperResult[]> {
  const cleanQuery = query.trim().slice(0, 220);
  if (!cleanQuery) return [];
  const params = new URLSearchParams({
    search: cleanQuery,
    'per-page': String(Math.min(12, Math.max(3, maxResults))),
    filter: 'is_retracted:false',
    select:
      'id,doi,display_name,publication_year,publication_date,cited_by_count,is_retracted,abstract_inverted_index,referenced_works,open_access,primary_location,authorships',
  });
  const data = await fetchJsonWithTimeout<{ results?: OpenAlexWork[] }>(
    `https://api.openalex.org/works?${params.toString()}`,
    9_500,
    signal,
  );
  if (!data?.results) return [];
  return data.results
    .map((w) => mapOpenAlexWorkToPaper(w, 'seed', 0))
    .filter((p): p is AcademicPaperResult => Boolean(p))
    .slice(0, maxResults);
}

/**
 * 2. arXiv Atom API (Math, Physics, CS, Quantitative Biology/Finance — free, zero API key).
 */
export async function searchArxiv(
  query: string,
  maxResults = 6,
  signal?: AbortSignal,
): Promise<AcademicPaperResult[]> {
  const cleanQuery = query
    .replace(/[^\w\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);
  if (!cleanQuery) return [];
  const params = new URLSearchParams({
    search_query: `all:${cleanQuery}`,
    start: '0',
    max_results: String(Math.min(10, Math.max(3, maxResults))),
    sortBy: 'relevance',
    sortOrder: 'descending',
  });
  const xml = await fetchTextWithTimeout(
    `https://export.arxiv.org/api/query?${params.toString()}`,
    9_500,
    signal,
  );
  if (!xml) return [];
  return parseArxivAtomXml(xml, maxResults);
}

/**
 * 3. PubMed / NCBI E-utilities API (Biomedical & life sciences — free, zero API key required).
 */
export async function searchPubMed(
  query: string,
  maxResults = 6,
  signal?: AbortSignal,
): Promise<AcademicPaperResult[]> {
  const cleanQuery = query.trim().slice(0, 200);
  if (!cleanQuery) return [];
  const searchParams = new URLSearchParams({
    db: 'pubmed',
    term: cleanQuery,
    retmax: String(Math.min(10, Math.max(3, maxResults))),
    retmode: 'json',
    sort: 'relevance',
  });
  const searchData = await fetchJsonWithTimeout<{ esearchresult?: { idlist?: string[] } }>(
    `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?${searchParams.toString()}`,
    8_500,
    signal,
  );
  const ids = (searchData?.esearchresult?.idlist ?? []).slice(0, maxResults);
  if (ids.length === 0) return [];

  const summaryParams = new URLSearchParams({
    db: 'pubmed',
    id: ids.join(','),
    retmode: 'json',
  });
  const summaryData = await fetchJsonWithTimeout<{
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
    signal,
  );

  // Also fetch abstracts via efetch XML (best-effort)
  const abstractByPmid = new Map<string, string>();
  try {
    const efetchXml = await fetchTextWithTimeout(
      `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi?db=pubmed&id=${ids.join(',')}&retmode=xml`,
      7_500,
      signal,
    );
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
  } catch {
    // Proceed cleanly with summary metadata if efetch times out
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
}

/**
 * 4. Crossref REST API (Authoritative DOI registry, publisher metadata & retraction verification).
 */
export async function searchCrossref(
  query: string,
  maxResults = 6,
  signal?: AbortSignal,
): Promise<AcademicPaperResult[]> {
  const cleanQuery = query.trim().slice(0, 200);
  if (!cleanQuery) return [];
  const params = new URLSearchParams({
    query: cleanQuery,
    rows: String(Math.min(10, Math.max(3, maxResults))),
    select: 'DOI,title,author,container-title,published,is-referenced-by-count,abstract,URL,update-to',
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
      }>;
    };
  }>(`https://api.crossref.org/works?${params.toString()}`, 9_000, signal);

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
      citationHop: 0,
      citationRelation: 'seed',
    });
  }

  return results;
}

export async function runAcademicSearchProvider(
  provider: AcademicProviderId,
  query: string,
  maxResults = 6,
  signal?: AbortSignal,
): Promise<AcademicPaperResult[]> {
  switch (provider) {
    case 'openalex':
      return searchOpenAlex(query, maxResults, signal);
    case 'arxiv':
      return searchArxiv(query, maxResults, signal);
    case 'pubmed':
      return searchPubMed(query, maxResults, signal);
    case 'crossref':
      return searchCrossref(query, maxResults, signal);
  }
}

/**
 * 1-Hop Citation-Graph Expansion (Method 2 — PaperQA2 / Falcon style):
 * Takes top OpenAlex seed papers and crawls:
 *  - Backward References (seminal foundational works referenced by the seeds)
 *  - Forward Citations ("cited-by" recent 2023–2026 follow-up studies citing the seeds)
 * Deduplicates, filters out retractions, and ranks candidates by relevance + citation impact.
 */
export async function expandAcademicCitationGraph(params: {
  seedEvidence: Array<EvidenceRecord & { referencedWorkIds?: string[] }>;
  queryTerms: string[];
  existingUrls: Set<string>;
  existingDois: Set<string>;
  maxExpandedPapers?: number;
  signal?: AbortSignal;
}): Promise<{
  expanded: AcademicPaperResult[];
  seedsCrawled: number;
  backwardCount: number;
  forwardCount: number;
}> {
  const {
    seedEvidence,
    queryTerms,
    existingUrls,
    existingDois,
    maxExpandedPapers = 12,
    signal,
  } = params;

  // Pick top seed papers with an OpenAlex ID (or DOI we can resolve) prioritized by citation count & presence of refs
  const openAlexSeeds = seedEvidence
    .filter((ev) => Boolean(ev.openAlexId) && !ev.isRetracted)
    .sort((a, b) => (b.citationCount ?? 0) - (a.citationCount ?? 0))
    .slice(0, 6);

  if (openAlexSeeds.length === 0 || signal?.aborted) {
    return { expanded: [], seedsCrawled: 0, backwardCount: 0, forwardCount: 0 };
  }

  const seedOpenAlexIds = new Set(openAlexSeeds.map((s) => s.openAlexId!));
  const backwardIds: Array<{ workId: string; fromEvId: string }> = [];
  for (const seed of openAlexSeeds) {
    for (const refId of (seed.referencedWorkIds ?? []).slice(0, 4)) {
      if (!seedOpenAlexIds.has(refId)) {
        backwardIds.push({ workId: refId, fromEvId: seed.id });
      }
    }
  }
  const uniqueBackwardMap = new Map<string, string>();
  for (const item of backwardIds) {
    if (!uniqueBackwardMap.has(item.workId)) {
      uniqueBackwardMap.set(item.workId, item.fromEvId);
    }
    if (uniqueBackwardMap.size >= 16) break;
  }

  const selectFields =
    'id,doi,display_name,publication_year,publication_date,cited_by_count,is_retracted,abstract_inverted_index,open_access,primary_location,authorships';

  const backwardPromise = (async (): Promise<AcademicPaperResult[]> => {
    if (uniqueBackwardMap.size === 0 || signal?.aborted) return [];
    const idFilter = Array.from(uniqueBackwardMap.keys()).join('|');
    const url = `https://api.openalex.org/works?filter=openalex:${encodeURIComponent(idFilter)},is_retracted:false&per-page=16&sort=cited_by_count:desc&select=${selectFields}`;
    const data = await fetchJsonWithTimeout<{ results?: OpenAlexWork[] }>(url, 9_500, signal);
    if (!data?.results) return [];
    return data.results
      .map((w) => {
        const oid = normalizeOpenAlexId(w.id);
        return mapOpenAlexWorkToPaper(w, 'reference', 1, oid ? uniqueBackwardMap.get(oid) : openAlexSeeds[0].id);
      })
      .filter((p): p is AcademicPaperResult => Boolean(p));
  })();

  // Forward citations: newest high-impact papers citing our top 3 seeds
  const forwardPromises = openAlexSeeds.slice(0, 3).map(async (seed) => {
    if (signal?.aborted) return [] as AcademicPaperResult[];
    const url = `https://api.openalex.org/works?filter=cites:${encodeURIComponent(seed.openAlexId!)},is_retracted:false&per-page=6&sort=publication_year:desc,cited_by_count:desc&select=${selectFields}`;
    const data = await fetchJsonWithTimeout<{ results?: OpenAlexWork[] }>(url, 9_000, signal);
    if (!data?.results) return [];
    return data.results
      .map((w) => mapOpenAlexWorkToPaper(w, 'cited_by', 1, seed.id))
      .filter((p): p is AcademicPaperResult => Boolean(p));
  });

  const [backwardPapers, ...forwardBatches] = await Promise.all([backwardPromise, ...forwardPromises]);
  const forwardPapers = forwardBatches.flat();

  const merged = deduplicateAcademicPapers([...backwardPapers, ...forwardPapers]).filter((p) => {
    if (p.isRetracted) return false;
    const normUrl = p.url.trim().toLowerCase();
    if (existingUrls.has(normUrl)) return false;
    if (p.doi && existingDois.has(p.doi.toLowerCase())) return false;
    if (p.openAlexId && seedOpenAlexIds.has(p.openAlexId)) return false;
    return true;
  });

  merged.sort((a, b) => scoreAcademicCandidate(b, queryTerms) - scoreAcademicCandidate(a, queryTerms));
  const top = merged.slice(0, maxExpandedPapers);

  return {
    expanded: top,
    seedsCrawled: openAlexSeeds.length,
    backwardCount: top.filter((p) => p.citationRelation === 'reference').length,
    forwardCount: top.filter((p) => p.citationRelation === 'cited_by').length,
  };
}

/**
 * Verifies a batch of DOIs against Crossref to enrich missing publication years, citation counts,
 * venues, and detect retracted papers (best-effort, strictly time-bounded).
 */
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
      const data = await fetchJsonWithTimeout<{
        message?: {
          'is-referenced-by-count'?: number;
          'container-title'?: string[];
          published?: { 'date-parts'?: number[][] };
          'update-to'?: Array<{ type?: string; label?: string }>;
        };
      }>(`https://api.crossref.org/works/${encodeURIComponent(rec.doi)}`, 5_500, signal);
      const msg = data?.message;
      if (!msg) return;
      checked += 1;
      if (typeof msg['is-referenced-by-count'] === 'number') {
        rec.citationCount = Math.max(rec.citationCount ?? 0, msg['is-referenced-by-count']);
      }
      if (!rec.venue && msg['container-title']?.[0]) {
        rec.venue = msg['container-title'][0];
      }
      if (!rec.publicationYear && msg.published?.['date-parts']?.[0]?.[0]) {
        rec.publicationYear = msg.published['date-parts'][0][0];
      }
      const retracted = (msg['update-to'] ?? []).some((u) =>
        /retract/i.test(`${u.type ?? ''} ${u.label ?? ''}`),
      );
      if (retracted) {
        rec.isRetracted = true;
        retractedFound += 1;
      }
    }),
  );

  return { checked, retractedFound };
}
