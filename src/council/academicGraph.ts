import type { ResearchProviderId } from './types';

export type AcademicProviderId = 'openalex' | 'arxiv' | 'pubmed' | 'crossref';

export const ACADEMIC_PROVIDERS: AcademicProviderId[] = [
  'openalex',
  'arxiv',
  'pubmed',
  'crossref',
];

export interface AcademicPaperResult {
  provider: AcademicProviderId;
  title: string;
  url: string;
  abstract: string;
  authors: string[];
  venue?: string;
  publicationYear?: number;
  publishedDate?: string;
  doi?: string;
  citationCount?: number;
  openAlexId?: string;
  arxivId?: string;
  pmid?: string;
  isOpenAccess?: boolean;
  isRetracted?: boolean;
  referencedWorkIds?: string[];
  citationHop?: number;
  citationRelation?: 'seed' | 'reference' | 'cited_by';
  citedFromEvidenceId?: string;
}

/**
 * Reconstructs plain-text abstract prose from an OpenAlex `abstract_inverted_index` map.
 */
export function reconstructOpenAlexAbstract(
  invertedIndex?: Record<string, number[]> | null,
  maxChars = 1600,
): string {
  if (!invertedIndex || typeof invertedIndex !== 'object') return '';
  const pairs: Array<[number, string]> = [];
  for (const [word, positions] of Object.entries(invertedIndex)) {
    if (!Array.isArray(positions)) continue;
    for (const pos of positions) {
      if (typeof pos === 'number' && Number.isFinite(pos) && pos >= 0) {
        pairs.push([pos, word]);
      }
    }
  }
  if (pairs.length === 0) return '';
  pairs.sort((a, b) => a[0] - b[0]);
  const text = pairs
    .map(([, word]) => word)
    .join(' ')
    .replace(/\s+([,.;:?!])/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > maxChars ? `${text.slice(0, maxChars - 1).trim()}…` : text;
}

/**
 * Normalizes a DOI string or DOI URL into bare lowercase `10.xxxx/...` form.
 */
export function normalizeDoi(raw?: string | null): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  let cleaned = raw.trim();
  cleaned = cleaned.replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '');
  cleaned = cleaned.replace(/^doi:\s*/i, '');
  cleaned = cleaned.replace(/[.,;)\]]+$/, '').trim();
  if (!/^10\.\d{4,9}\/\S+$/i.test(cleaned)) return undefined;
  return cleaned.toLowerCase();
}

/**
 * Extracts bare OpenAlex work ID (`W1234567890`) from a full URL or raw ID.
 */
export function normalizeOpenAlexId(raw?: string | null): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const match = raw.match(/(W\d{5,})/i);
  return match ? match[1].toUpperCase() : undefined;
}

/**
 * Parses arXiv Atom XML feed into structured `AcademicPaperResult[]` without external XML dependencies.
 */
export function parseArxivAtomXml(xml: string, maxResults = 8): AcademicPaperResult[] {
  if (!xml || typeof xml !== 'string') return [];
  const entries = xml.match(/<entry\b[^>]*>[\s\S]*?<\/entry>/gi) ?? [];
  const results: AcademicPaperResult[] = [];

  const decodeXml = (s: string) =>
    s
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, "'")
      .replace(/\s+/g, ' ')
      .trim();

  for (const entry of entries) {
    if (results.length >= maxResults) break;

    const idRaw = entry.match(/<id>([\s\S]*?)<\/id>/i)?.[1]?.trim() ?? '';
    const titleRaw = entry.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '';
    const summaryRaw = entry.match(/<summary[^>]*>([\s\S]*?)<\/summary>/i)?.[1] ?? '';
    const publishedRaw = entry.match(/<published>([\s\S]*?)<\/published>/i)?.[1]?.trim() ?? '';
    const doiRaw = entry.match(/<arxiv:doi[^>]*>([\s\S]*?)<\/arxiv:doi>/i)?.[1]?.trim();
    const journalRaw = entry.match(/<arxiv:journal_ref[^>]*>([\s\S]*?)<\/arxiv:journal_ref>/i)?.[1];
    const primaryCat = entry.match(/<arxiv:primary_category[^>]*term="([^"]+)"/i)?.[1];

    const authorMatches = Array.from(
      entry.matchAll(/<author\b[^>]*>[\s\S]*?<name>([\s\S]*?)<\/name>[\s\S]*?<\/author>/gi),
    );
    const authors = authorMatches
      .map((m) => decodeXml(m[1]))
      .filter(Boolean)
      .slice(0, 8);

    const title = decodeXml(titleRaw);
    const abstract = decodeXml(summaryRaw).slice(0, 1500);
    if (!title || title.length < 4) continue;

    const arxivIdMatch = idRaw.match(/arxiv\.org\/abs\/([^\s?#]+)/i);
    const arxivId = arxivIdMatch?.[1]?.trim();
    const canonicalUrl = arxivId ? `https://arxiv.org/abs/${arxivId}` : idRaw.replace(/^http:\/\//i, 'https://');
    const yearMatch = publishedRaw.match(/^(\d{4})/);
    const publicationYear = yearMatch ? Number(yearMatch[1]) : undefined;
    const publishedDate = publishedRaw ? publishedRaw.slice(0, 10) : undefined;
    const doi = normalizeDoi(doiRaw);
    const venue = journalRaw
      ? decodeXml(journalRaw).slice(0, 100)
      : primaryCat
        ? `arXiv (${primaryCat})`
        : 'arXiv Preprint';

    results.push({
      provider: 'arxiv',
      title,
      url: canonicalUrl,
      abstract: abstract || `${title} — arXiv preprint.`,
      authors,
      venue,
      publicationYear,
      publishedDate,
      doi,
      arxivId,
      isOpenAccess: true,
      isRetracted: /\bretracted\b|\bwithdrawn\b/i.test(`${title} ${abstract.slice(0, 120)}`),
      citationHop: 0,
      citationRelation: 'seed',
    });
  }

  return results;
}

/**
 * Classifies a research prompt/track and returns the optimal free scientific database engines to query in parallel.
 */
export function selectAcademicEnginesForQuery(
  text: string,
  mode: 'fast' | 'deep' = 'deep',
): AcademicProviderId[] {
  const lower = text.toLowerCase();

  const isMathCsPhysics =
    /\b(theorem|proof|lemma|algebra|topology|manifold|differential|stochastic|eigenvalue|prime|riemann|quantum|physics|photon|fermion|plasma|fusion|smr|reactor|neutronics|thermodynamic|algorithm|transformer|neural|llm|attention|diffusion|optimization|gradient|cryptograph|compiler|robot|autonomous|battery|cathode|electrolyte|semiconductor|silicon|gpu|grid|power|compute|benchmark|arxiv)\b/.test(
      lower,
    );

  const isBioMed =
    /\b(clinical|trial|patient|disease|cancer|tumor|protein|gene|genomic|crispr|mrna|vaccine|drug|pharma|therapeutic|neuroscience|neuron|brain|cell|immune|antibiotic|pathology|epidemiolog|biomed|pubmed|cohort|placebo|receptor|enzyme|metabol|microbiome)\b/.test(
      lower,
    );

  const selected: AcademicProviderId[] = ['openalex'];

  if (isMathCsPhysics) {
    selected.push('arxiv');
  }
  if (isBioMed) {
    selected.push('pubmed');
  }

  // Always include Crossref in deep mode (or when no domain-specific repo matched) for formal DOI & publisher metadata
  if (mode === 'deep' || selected.length === 1) {
    selected.push('crossref');
  }
  // In deep mode for general STEM/quantitative topics, include arXiv as well if neither arXiv nor PubMed was added
  if (mode === 'deep' && !selected.includes('arxiv') && !selected.includes('pubmed')) {
    selected.push('arxiv');
  }

  return Array.from(new Set(selected)).slice(0, mode === 'fast' ? 2 : 3);
}

/**
 * Scores academic papers for relevance, recency, open access, and citation impact while penalizing retractions.
 */
export function scoreAcademicCandidate(
  paper: AcademicPaperResult,
  queryTerms: string[],
  currentYear = 2026,
): number {
  if (paper.isRetracted) return -100;
  const hay = `${paper.title} ${paper.abstract} ${paper.venue ?? ''}`.toLowerCase();
  let overlap = 0;
  for (const term of queryTerms) {
    if (term.length >= 3 && hay.includes(term.toLowerCase())) {
      overlap += 1;
    }
  }
  const lexicalScore = queryTerms.length > 0 ? (overlap / queryTerms.length) * 45 : 15;
  const citationScore = Math.min(28, Math.log10((paper.citationCount ?? 0) + 1) * 9);
  const age = paper.publicationYear ? Math.max(0, currentYear - paper.publicationYear) : 6;
  const recencyScore = age <= 2 ? 18 : age <= 5 ? 12 : age <= 10 ? 6 : 2;
  const oaBonus = paper.isOpenAccess ? 5 : 0;
  const abstractBonus = paper.abstract.length >= 160 ? 8 : 0;
  const hopAdjustment = paper.citationHop && paper.citationHop > 0 ? 4 : 0;
  return Math.round((lexicalScore + citationScore + recencyScore + oaBonus + abstractBonus + hopAdjustment) * 10) / 10;
}

/**
 * Deduplicates academic papers across OpenAlex, arXiv, PubMed, and Crossref using DOI, arXiv ID, or normalized title.
 * Prefers the richest record (longer abstract, higher citation metadata, DOI present).
 */
export function deduplicateAcademicPapers(papers: AcademicPaperResult[]): AcademicPaperResult[] {
  const byKey = new Map<string, AcademicPaperResult>();

  const normTitle = (t: string) =>
    t
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim()
      .slice(0, 90);

  const richness = (p: AcademicPaperResult) =>
    (p.abstract?.length ?? 0) +
    (p.doi ? 250 : 0) +
    (p.openAlexId ? 180 : 0) +
    ((p.citationCount ?? 0) > 0 ? 150 : 0) +
    (p.authors.length > 0 ? 80 : 0) +
    (p.referencedWorkIds && p.referencedWorkIds.length > 0 ? 120 : 0);

  for (const paper of papers) {
    const doiKey = paper.doi ? `doi:${paper.doi}` : null;
    const arxivKey = paper.arxivId ? `arxiv:${paper.arxivId.replace(/v\d+$/i, '')}` : null;
    const titleKey = `title:${normTitle(paper.title)}`;

    const existingKey =
      (doiKey && byKey.has(doiKey) ? doiKey : null) ??
      (arxivKey && byKey.has(arxivKey) ? arxivKey : null) ??
      (byKey.has(titleKey) ? titleKey : null);

    const primaryKey = existingKey ?? doiKey ?? arxivKey ?? titleKey;
    const prev = byKey.get(primaryKey);
    if (!prev) {
      byKey.set(primaryKey, paper);
      if (doiKey && doiKey !== primaryKey) byKey.set(doiKey, paper);
      if (titleKey !== primaryKey) byKey.set(titleKey, paper);
    } else if (richness(paper) > richness(prev)) {
      const merged: AcademicPaperResult = {
        ...prev,
        ...paper,
        doi: paper.doi || prev.doi,
        openAlexId: paper.openAlexId || prev.openAlexId,
        arxivId: paper.arxivId || prev.arxivId,
        pmid: paper.pmid || prev.pmid,
        citationCount: Math.max(paper.citationCount ?? 0, prev.citationCount ?? 0) || undefined,
        authors: paper.authors.length >= prev.authors.length ? paper.authors : prev.authors,
        referencedWorkIds:
          (paper.referencedWorkIds?.length ?? 0) >= (prev.referencedWorkIds?.length ?? 0)
            ? paper.referencedWorkIds
            : prev.referencedWorkIds,
        isRetracted: Boolean(paper.isRetracted || prev.isRetracted),
      };
      byKey.set(primaryKey, merged);
      if (doiKey) byKey.set(doiKey, merged);
      byKey.set(titleKey, merged);
    }
  }

  return Array.from(new Set(byKey.values()));
}

/**
 * Pure utility to assemble parallel specialist-authored chapters + executive framing into a single
 * clean, renumbered publication Markdown monograph without duplicated H1 headings or broken numbering.
 */
export interface DraftedChapterInput {
  chapterNumber: number;
  topic: string;
  authorName: string;
  markdown: string;
}

export function assembleMonographMarkdown(params: {
  title: string;
  mainThesis: string;
  executiveSectionMarkdown: string;
  chapters: DraftedChapterInput[];
  closingSectionMarkdown: string;
}): string {
  const { title, mainThesis, executiveSectionMarkdown, chapters, closingSectionMarkdown } = params;

  const stripCodeFence = (md: string) =>
    md
      .replace(/^```(?:markdown|md)?\s*\n/i, '')
      .replace(/\n```\s*$/i, '')
      .trim();

  const stripLeadingH1 = (md: string) =>
    md.replace(/^#\s+[^\n]+\n+/, '').trim();

  const cleanExec = stripCodeFence(executiveSectionMarkdown);
  const hasH1InExec = /^#\s+/.test(cleanExec);
  const headerBlock = hasH1InExec
    ? cleanExec
    : `# ${title}\n\n> **Central Thesis:** ${mainThesis}\n\n${cleanExec}`;

  const sortedChapters = [...chapters].sort((a, b) => a.chapterNumber - b.chapterNumber);
  const normalizedChapters = sortedChapters
    .map((ch, idx) => {
      const numStr = String(idx + 2).padStart(2, '0');
      let body = stripLeadingH1(stripCodeFence(ch.markdown));
      if (!body) return '';

      // Normalize the first H2 heading so sequential numbering (02., 03., 04. ...) is always exact
      const firstH2 = body.match(/^##\s+(.+)$/m);
      if (firstH2) {
        const cleanedHeading = firstH2[1].replace(/^\d{1,2}\.\s*/, '').trim();
        body = body.replace(/^##\s+.+$/m, `## ${numStr}. ${cleanedHeading}`);
      } else {
        body = `## ${numStr}. ${ch.topic}\n\n${body}`;
      }
      return body;
    })
    .filter(Boolean);

  const closingNum = sortedChapters.length + 2;
  let cleanClosing = stripLeadingH1(stripCodeFence(closingSectionMarkdown));
  // Renumber numbered H2 headings inside the closing block sequentially after the last chapter
  let nextClosingNum = closingNum;
  cleanClosing = cleanClosing.replace(/^##\s+(?:\d{1,2}\.\s*)?(.+)$/gm, (_match, rawHeading: string) => {
    const trimmed = rawHeading.trim();
    if (/^grounded reference ledger$/i.test(trimmed) || /^references$/i.test(trimmed)) {
      return `## ${trimmed}`;
    }
    const label = String(nextClosingNum).padStart(2, '0');
    nextClosingNum += 1;
    return `## ${label}. ${trimmed}`;
  });

  return [headerBlock, ...normalizedChapters, cleanClosing]
    .filter((part) => part && part.trim().length > 0)
    .join('\n\n---\n\n')
    .replace(/\n{4,}/g, '\n\n\n')
    .trim();
}

export function isAcademicProvider(id: ResearchProviderId | string): id is AcademicProviderId {
  return ACADEMIC_PROVIDERS.includes(id as AcademicProviderId);
}
