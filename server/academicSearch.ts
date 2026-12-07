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

export function getPoliteUserAgent(): string {
  const email = process.env.COUNCIL_CONTACT_EMAIL?.trim();
  return email ? `CouncilDeepResearch/3.0 (mailto:${email})` : 'CouncilDeepResearch/3.0';
}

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
        'User-Agent': getPoliteUserAgent(),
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
        'User-Agent': getPoliteUserAgent(),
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

// ── Open-Access Full-Text Resolvers (Unpaywall, EuropePMC JATS XML, Semantic Scholar, arXiv, OpenAlex) ──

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
  const xml = await fetchTextWithTimeout(
    `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(cleanId)}`,
    9_000,
    signal,
  );
  if (!xml) return null;
  const papers = parseArxivAtomXml(xml, 1);
  const paper = papers[0];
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
  const email = process.env.COUNCIL_CONTACT_EMAIL?.trim() || 'unpaywall@council-research.org';
  const data = await fetchJsonWithTimeout<{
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
    signal,
  );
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
      signal,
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
    signal,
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
  const fields = 'title,abstract,year,venue,authors,externalIds,openAccessPdf,url';
  const headers: Record<string, string> = {};
  if (process.env.SEMANTIC_SCHOLAR_API_KEY?.trim()) {
    headers['x-api-key'] = process.env.SEMANTIC_SCHOLAR_API_KEY.trim();
  }
  const data = await fetchJsonWithTimeout<{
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
    signal,
    headers,
  );
  if (!data || !data.title) return null;

  const pdfUrl =
    data.openAccessPdf?.url && /^https?:\/\//i.test(data.openAccessPdf.url)
      ? data.openAccessPdf.url
      : undefined;

  return {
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
  };
}

export async function resolveOpenAccessFullText(
  params: { doi?: string; arxivId?: string; pmid?: string; url?: string },
  signal?: AbortSignal,
): Promise<OpenAccessFullTextResolution | null> {
  const cleanDoi = normalizeDoi(params.doi);
  const cleanArxiv = normalizeArxivId(params.arxivId);
  const cleanPmid = params.pmid?.replace(/^pmid:\s*/i, '').trim();

  // 1. arXiv direct OA PDF/HTML
  if (cleanArxiv) {
    const urls = resolveArxivFullTextUrls(cleanArxiv);
    const meta = await fetchArxivMetadataById(cleanArxiv, signal);
    return {
      source: 'arxiv',
      pdfUrl: urls.pdfUrl,
      htmlUrl: urls.htmlUrl,
      landingUrl: urls.absUrl,
      metadata: meta ?? { arxivId: cleanArxiv, landingUrl: urls.absUrl },
    };
  }

  // 2. EuropePMC full-text JATS XML (clean structured full text for biomedical/life-science OA)
  if (cleanPmid || cleanDoi) {
    const epmc = await fetchEuropePmcFullTextXml(
      { doi: cleanDoi, pmid: cleanPmid },
      signal,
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

  // 3. Unpaywall OA PDF lookup by DOI
  let mergedMeta: ResolvedAcademicMetadata = {
    doi: cleanDoi,
    pmid: cleanPmid,
  };
  if (cleanDoi) {
    const upw = await resolveUnpaywallOpenAccess(cleanDoi, signal);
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

  // 4. Semantic Scholar OA PDF lookup (supports DOI:, ARXIV:, PMID:)
  const s2Id = cleanDoi
    ? `DOI:${cleanDoi}`
    : cleanPmid
      ? `PMID:${cleanPmid}`
      : undefined;
  if (s2Id) {
    const s2 = await resolveSemanticScholarPaper(s2Id, signal);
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

  // 5. OpenAlex OA PDF fallback
  if (cleanDoi) {
    const oaWork = await fetchJsonWithTimeout<OpenAlexWork>(
      `https://api.openalex.org/works/https://doi.org/${encodeURIComponent(cleanDoi)}`,
      8_000,
      signal,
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
}
