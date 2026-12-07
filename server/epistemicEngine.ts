import { Type } from '@google/genai';
import type {
  CitationCheck,
  CitationStance,
  CitationStanceExcerpt,
  CitationStanceSummary,
  CitationVerdict,
  EpistemicTier,
  EpistemicTierLabel,
  EvidenceRecord,
} from '../src/council/types';
import { normalizeDoi } from '../src/council/academicGraph';
import { getPoliteUserAgent } from './academicSearch';
import type { StructuredModelCaller } from './scholarlyPipeline';

export const EPISTEMIC_TIER_LABELS: Record<EpistemicTier, EpistemicTierLabel> = {
  1: 'Tier 1: Peer-Reviewed / Official',
  2: 'Tier 2: Preprint / Working Paper',
  3: 'Tier 3: Reputable Press / Trade',
  4: 'Tier 4: Social / Blog / Unverified',
};

const TIER1_PUBLISHERS_AND_DOMAINS = [
  'nature.com',
  'science.org',
  'sciencemag.org',
  'cell.com',
  'thelancet.com',
  'nejm.org',
  'jamanetwork.com',
  'bmj.com',
  'pnas.org',
  'ieeexplore.ieee.org',
  'dl.acm.org',
  'springer.com',
  'link.springer.com',
  'sciencedirect.com',
  'elsevier.com',
  'onlinelibrary.wiley.com',
  'academic.oup.com',
  'cambridge.org',
  'tandfonline.com',
  'journals.sagepub.com',
  'plos.org',
  'journals.plos.org',
  'frontiersin.org',
  'mdpi.com',
  'acs.org',
  'pubs.acs.org',
  'rsc.org',
  'aps.org',
  'iopscience.iop.org',
  'pubmed.ncbi.nlm.nih.gov',
  'ncbi.nlm.nih.gov',
  'pmc.ncbi.nlm.nih.gov',
  'europepmc.org',
  'cochranelibrary.com',
  'who.int',
  'un.org',
  'oecd.org',
  'worldbank.org',
  'imf.org',
  'ipcc.ch',
  'zenodo.org',
  'figshare.com',
  'datadryad.org',
  'clinicaltrials.gov',
  'sec.gov',
  'fda.gov',
  'nih.gov',
  'cdc.gov',
  'nasa.gov',
  'ferc.gov',
  'eia.gov',
  'epa.gov',
  'nist.gov',
  'nsf.gov',
  'europa.eu',
  'ec.europa.eu',
];

const TIER2_PREPRINT_AND_THINKTANK_DOMAINS = [
  'arxiv.org',
  'biorxiv.org',
  'medrxiv.org',
  'chemrxiv.org',
  'ssrn.com',
  'papers.ssrn.com',
  'nber.org',
  'osf.io',
  'preprints.org',
  'researchsquare.com',
  'psyarxiv.com',
  'eartharxiv.org',
  'techrxiv.org',
  'rand.org',
  'brookings.edu',
  'chathamhouse.org',
  'iea.org',
  'irena.org',
  'rmi.org',
  'pewresearch.org',
  'ourworldindata.org',
  'cfr.org',
  'csis.org',
  'mckinsey.com',
  'bcg.com',
  'bain.com',
  'bnef.com',
  'github.com',
  'ietf.org',
  'w3.org',
];

const TIER3_PRESS_AND_TRADE_DOMAINS = [
  'reuters.com',
  'bloomberg.com',
  'ft.com',
  'wsj.com',
  'economist.com',
  'nytimes.com',
  'washingtonpost.com',
  'theguardian.com',
  'apnews.com',
  'bbc.com',
  'bbc.co.uk',
  'scientificamerican.com',
  'quantamagazine.org',
  'technologyreview.com',
  'arstechnica.com',
  'wired.com',
  'theverge.com',
  'spectrum.ieee.org',
  'statnews.com',
  'fiercepharma.com',
  'canarymedia.com',
  'utilitydive.com',
  'techcrunch.com',
  'cnbc.com',
  'forbes.com',
  'axios.com',
  'politico.com',
  'theatlantic.com',
  'newyorker.com',
  'wikipedia.org',
  'en.wikipedia.org',
];

const TIER4_SOCIAL_AND_BLOG_DOMAINS = [
  'facebook.com',
  'm.facebook.com',
  'fb.com',
  'twitter.com',
  'x.com',
  'reddit.com',
  'old.reddit.com',
  'redd.it',
  'tiktok.com',
  'instagram.com',
  'threads.net',
  'quora.com',
  'pinterest.com',
  'tumblr.com',
  'medium.com',
  'blogspot.com',
  'wordpress.com',
  'substack.com',
  'wixsite.com',
  'weebly.com',
  'hubpages.com',
  'vocal.media',
  'dev.to',
  'hashnode.dev',
  'bsky.app',
  'mastodon.social',
  'discord.com',
  't.me',
  'telegram.me',
  'youtube.com',
  'youtu.be',
  'aioapex.com',
  'greatitself.com',
];

function extractHostname(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
}

function matchesDomainList(hostname: string, domains: string[]): boolean {
  if (!hostname) return false;
  return domains.some((d) => hostname === d || hostname.endsWith(`.${d}`));
}

function isPreprintDoi(doi?: string): boolean {
  if (!doi) return false;
  const clean = (normalizeDoi(doi) ?? doi).toLowerCase();
  return (
    clean.startsWith('10.48550/arxiv') ||
    clean.startsWith('10.1101/') ||
    clean.startsWith('10.2139/ssrn') ||
    clean.startsWith('10.31234/') ||
    clean.startsWith('10.20944/preprints') ||
    clean.startsWith('10.21203/rs.')
  );
}

export interface EpistemicTierClassification {
  tier: EpistemicTier;
  label: EpistemicTierLabel;
  reason: string;
}

/**
 * Deterministic + heuristic Epistemic Source Tiering (T1–T4).
 */
export function classifyEpistemicTier(
  evidence: Pick<
    EvidenceRecord,
    'url' | 'title' | 'venue' | 'doi' | 'arxivId' | 'pmid' | 'provider' | 'rawSnippet'
  >,
): EpistemicTierClassification {
  const url = (evidence.url || '').trim();
  const hostname = extractHostname(url);
  const pathLower = (() => {
    try {
      return new URL(url).pathname.toLowerCase();
    } catch {
      return '';
    }
  })();

  // 1. Explicit Tier 4 social media / unverified blogs take precedence even if scraped via web search
  if (
    matchesDomainList(hostname, TIER4_SOCIAL_AND_BLOG_DOMAINS) ||
    (hostname === 'linkedin.com' && (pathLower.startsWith('/posts') || pathLower.startsWith('/feed'))) ||
    hostname.includes('.blogspot.') ||
    hostname.includes('.wordpress.')
  ) {
    return {
      tier: 4,
      label: EPISTEMIC_TIER_LABELS[4],
      reason: `Social media or unverified blog domain (${hostname || 'unverified source'}).`,
    };
  }

  // 2. Preprints (Tier 2) — check before generic DOI so arXiv/bioRxiv DOIs land in Tier 2
  if (
    evidence.provider === 'arxiv' ||
    Boolean(evidence.arxivId) ||
    isPreprintDoi(evidence.doi) ||
    matchesDomainList(hostname, TIER2_PREPRINT_AND_THINKTANK_DOMAINS) ||
    /\b(preprint|working paper|arxiv|biorxiv|medrxiv|ssrn)\b/i.test(evidence.venue || '')
  ) {
    const reason =
      evidence.arxivId || evidence.provider === 'arxiv' || hostname.includes('arxiv')
        ? 'Preprint repository (arXiv / non-peer-reviewed preprint).'
        : isPreprintDoi(evidence.doi)
          ? `Preprint DOI (${evidence.doi}).`
          : `Preprint, working paper, or institutional think-tank (${hostname || evidence.venue || 'working paper'}).`;
    return {
      tier: 2,
      label: EPISTEMIC_TIER_LABELS[2],
      reason,
    };
  }

  // 3. Tier 1: Peer-reviewed academic / official government / regulatory / primary datasets
  if (
    evidence.provider === 'pubmed' ||
    Boolean(evidence.pmid) ||
    (Boolean(evidence.doi) && !isPreprintDoi(evidence.doi)) ||
    evidence.provider === 'crossref' ||
    evidence.provider === 'openalex' ||
    matchesDomainList(hostname, TIER1_PUBLISHERS_AND_DOMAINS) ||
    /\.(gov|edu|mil|int)$/.test(hostname) ||
    /\.gov\.[a-z]{2}$/.test(hostname) ||
    /\.ac\.[a-z]{2}$/.test(hostname)
  ) {
    const reason = evidence.pmid
      ? `PubMed-indexed peer-reviewed literature (PMID ${evidence.pmid}).`
      : evidence.doi
        ? `Peer-reviewed DOI-indexed publication (${evidence.doi}).`
        : /\.(gov|edu|mil|int)$|\.gov\.[a-z]{2}$|\.ac\.[a-z]{2}$/.test(hostname)
          ? `Official institutional / government / academic domain (${hostname}).`
          : `Recognized peer-reviewed publisher or primary repository (${hostname || evidence.venue || evidence.provider}).`;
    return {
      tier: 1,
      label: EPISTEMIC_TIER_LABELS[1],
      reason,
    };
  }

  // 4. User-curated local library documents (vault_rag)
  if (evidence.provider === 'vault_rag') {
    return {
      tier: 1,
      label: EPISTEMIC_TIER_LABELS[1],
      reason: 'Primary document from user Knowledge Library.',
    };
  }

  // 5. Tier 3: Reputable journalism & industry trade press
  if (matchesDomainList(hostname, TIER3_PRESS_AND_TRADE_DOMAINS)) {
    return {
      tier: 3,
      label: EPISTEMIC_TIER_LABELS[3],
      reason: `Reputable journalism or technical trade publication (${hostname}).`,
    };
  }

  // Heuristic blog-spam detection for unknown domains
  if (
    /\b(reddit|facebook post|tweet|blog post|forum thread)\b/i.test(
      `${evidence.title} ${evidence.rawSnippet.slice(0, 180)}`,
    ) &&
    !hostname
  ) {
    return {
      tier: 4,
      label: EPISTEMIC_TIER_LABELS[4],
      reason: 'Unverified social or forum post without primary citation metadata.',
    };
  }

  // Default: Tier 3 general web / industry source
  return {
    tier: 3,
    label: EPISTEMIC_TIER_LABELS[3],
    reason: hostname
      ? `General web / industry source (${hostname}).`
      : 'General web / secondary source.',
  };
}

/**
 * Classifies all evidence records and applies the `blockTier4Sources` policy.
 * When `blockTier4Sources` is true, Tier 4 records are marked `tierBlocked: true` and excluded from `allowed`.
 */
export function filterEvidenceByEpistemicPolicy(
  evidence: EvidenceRecord[],
  blockTier4Sources: boolean,
): {
  allowed: EvidenceRecord[];
  blocked: EvidenceRecord[];
  all: EvidenceRecord[];
  tierBreakdown: Record<EpistemicTier, number>;
} {
  const tierBreakdown: Record<EpistemicTier, number> = { 1: 0, 2: 0, 3: 0, 4: 0 };
  const allowed: EvidenceRecord[] = [];
  const blocked: EvidenceRecord[] = [];
  const all: EvidenceRecord[] = [];

  for (const ev of evidence) {
    const cls = classifyEpistemicTier(ev);
    const tierBlocked = Boolean(blockTier4Sources && cls.tier === 4);
    const enriched: EvidenceRecord = {
      ...ev,
      epistemicTier: cls.tier,
      epistemicTierLabel: cls.label,
      epistemicTierReason: cls.reason,
      tierBlocked,
    };
    tierBreakdown[cls.tier] += 1;
    all.push(enriched);
    if (tierBlocked || enriched.isRetracted) {
      blocked.push(enriched);
    } else {
      allowed.push(enriched);
    }
  }

  return { allowed, blocked, all, tierBreakdown };
}

// ---------------------------------------------------------------------------
// Retraction & Crossmark Verification (Crossref + OpenAlex)
// ---------------------------------------------------------------------------

export interface RetractionCheckResult {
  doi: string;
  crossmarkChecked: boolean;
  isRetracted: boolean;
  retractionNote?: string;
}

async function fetchJsonSafe<T>(
  url: string,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      signal: controller.signal,
      headers: {
        'User-Agent': getPoliteUserAgent(),
        Accept: 'application/json',
      },
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

interface CrossrefWorkResponse {
  message?: {
    title?: string[];
    'update-to'?: Array<{
      type?: string;
      label?: string;
      DOI?: string;
      updated?: { 'date-parts'?: number[][] };
    }>;
    'updated-by'?: Array<{
      type?: string;
      label?: string;
      DOI?: string;
      updated?: { 'date-parts'?: number[][] };
    }>;
    relation?: Record<string, Array<{ id?: string; 'id-type'?: string }>>;
    assertion?: Array<{ name?: string; label?: string; value?: string }>;
  };
}

interface OpenAlexRetractionResponse {
  id?: string;
  doi?: string;
  is_retracted?: boolean;
  title?: string;
}

/**
 * Verifies a single DOI against Crossref Crossmark / update-to / updated-by AND OpenAlex `is_retracted`.
 */
export async function verifyDoiRetractionAndCrossmark(
  rawDoi: string,
  options?: {
    fetchImpl?: typeof fetch;
    signal?: AbortSignal;
    timeoutMs?: number;
  },
): Promise<RetractionCheckResult> {
  const doi = normalizeDoi(rawDoi);
  if (!doi) {
    return { doi: rawDoi, crossmarkChecked: false, isRetracted: false };
  }

  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? 6000;
  const encodedDoi = encodeURIComponent(doi);

  const [crossref, openalex] = await Promise.all([
    fetchJsonSafe<CrossrefWorkResponse>(
      `https://api.crossref.org/works/${encodedDoi}`,
      fetchImpl,
      timeoutMs,
      options?.signal,
    ),
    fetchJsonSafe<OpenAlexRetractionResponse>(
      `https://api.openalex.org/works/https://doi.org/${encodedDoi}?select=id,doi,is_retracted,title`,
      fetchImpl,
      timeoutMs,
      options?.signal,
    ),
  ]);

  const checked = Boolean(crossref || openalex);
  const notes: string[] = [];
  let isRetracted = false;

  if (crossref?.message) {
    const msg = crossref.message;
    const titleStr = (msg.title ?? []).join(' ');
    if (/^\s*retracted\b|retraction notice/i.test(titleStr)) {
      isRetracted = true;
      notes.push('Crossref title indicates retraction');
    }

    const updates = [...(msg['updated-by'] ?? []), ...(msg['update-to'] ?? [])];
    for (const upd of updates) {
      const kind = `${upd.type || ''} ${upd.label || ''}`.toLowerCase();
      if (kind.includes('retract') || kind.includes('withdrawal') || kind.includes('expression_of_concern')) {
        isRetracted = true;
        notes.push(
          `Crossmark ${upd.label || upd.type || 'update'}${upd.DOI ? ` (DOI: ${upd.DOI})` : ''}`,
        );
      }
    }

    const retractedBy = msg.relation?.['is-retracted-by'];
    if (Array.isArray(retractedBy) && retractedBy.length > 0) {
      isRetracted = true;
      const noticeDoi = retractedBy[0]?.id;
      notes.push(`Crossref relation is-retracted-by${noticeDoi ? ` (${noticeDoi})` : ''}`);
    }

    for (const assertion of msg.assertion ?? []) {
      const combined = `${assertion.name || ''} ${assertion.label || ''} ${assertion.value || ''}`.toLowerCase();
      if (combined.includes('retract')) {
        isRetracted = true;
        notes.push(`Crossmark assertion: ${assertion.label || assertion.name || 'retracted'}`);
      }
    }
  }

  if (openalex?.is_retracted) {
    isRetracted = true;
    notes.push('OpenAlex marks this work as is_retracted=true');
  }

  return {
    doi,
    crossmarkChecked: checked,
    isRetracted,
    retractionNote: notes.length > 0 ? Array.from(new Set(notes)).join('; ') : undefined,
  };
}

/**
 * Runs retraction & Crossmark verification across all evidence records with DOIs (bounded concurrency).
 */
export async function verifyRetractionsForEvidence(
  evidence: EvidenceRecord[],
  options?: {
    fetchImpl?: typeof fetch;
    signal?: AbortSignal;
    concurrency?: number;
    timeoutMs?: number;
  },
): Promise<{ evidence: EvidenceRecord[]; checkedCount: number; retractedCount: number }> {
  const concurrency = Math.max(1, Math.min(6, options?.concurrency ?? 4));
  const updated = [...evidence];
  const targets: number[] = [];

  for (let i = 0; i < updated.length; i++) {
    const ev = updated[i];
    if (ev.doi && !ev.crossmarkChecked) {
      targets.push(i);
    }
  }

  let cursor = 0;
  let checkedCount = 0;
  let retractedCount = 0;

  async function worker() {
    while (cursor < targets.length) {
      if (options?.signal?.aborted) break;
      const idx = targets[cursor++];
      const ev = updated[idx];
      if (!ev.doi) continue;
      const res = await verifyDoiRetractionAndCrossmark(ev.doi, {
        fetchImpl: options?.fetchImpl,
        signal: options?.signal,
        timeoutMs: options?.timeoutMs,
      });
      if (res.crossmarkChecked) {
        checkedCount += 1;
      }
      const isRetracted = Boolean(ev.isRetracted || res.isRetracted);
      if (isRetracted) {
        retractedCount += 1;
      }
      updated[idx] = {
        ...ev,
        crossmarkChecked: ev.crossmarkChecked || res.crossmarkChecked,
        isRetracted,
        retractionNote: res.retractionNote ?? ev.retractionNote,
      };
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, targets.length)) }, () => worker()));

  return {
    evidence: updated,
    checkedCount,
    retractedCount: updated.filter((e) => e.isRetracted).length,
  };
}

// ---------------------------------------------------------------------------
// Open Citation-Stance Classifier (Support / Contrast / Mention)
// ---------------------------------------------------------------------------

const CONTRAST_PATTERNS = [
  /\bcontradict(?:s|ed|ing|ion)?\b/i,
  /\brefut(?:e|es|ed|ing|ation)\b/i,
  /\bdisput(?:e|es|ed|ing)\b/i,
  /\bchalleng(?:e|es|ed|ing)\b/i,
  /\binconsistent with\b/i,
  /\bcontrary to\b/i,
  /\bfailed to replicate\b/i,
  /\bdid not replicate\b/i,
  /\boverestimat(?:e|es|ed|ing)\b/i,
  /\bunderestimat(?:e|es|ed|ing)\b/i,
  /\bdisagre(?:e|es|ed|ing|ement)\b/i,
  /\bdiverg(?:e|es|ed|ing)\b/i,
  /\bin contrast to\b/i,
  /\bcasts? doubt\b/i,
  /\bflawed\b/i,
  /\bretracted\b/i,
  /\boppos(?:e|es|ed|ing)\b/i,
  /\bhowever,\b/i,
  /\bwhereas\b/i,
];

const SUPPORT_PATTERNS = [
  /\bconfirm(?:s|ed|ing|ation)?\b/i,
  /\bcorroborat(?:e|es|ed|ing|ion)\b/i,
  /\bconsistent with\b/i,
  /\bin line with\b/i,
  /\breplicat(?:e|es|ed|ing)\b/i,
  /\bvalidat(?:e|es|ed|ing)\b/i,
  /\bsupport(?:s|ed|ing)?\b/i,
  /\bagre(?:e|es|ed|ing) with\b/i,
  /\baligns? with\b/i,
  /\breproduc(?:e|es|ed|ing)\b/i,
  /\breinforc(?:e|es|ed|ing)\b/i,
  /\bsubstantiat(?:e|es|ed|ing)\b/i,
  /\bverif(?:y|ies|ied)\b/i,
];

export function classifySentenceStance(sentence: string): CitationStance {
  const contrastHits = CONTRAST_PATTERNS.filter((re) => re.test(sentence)).length;
  const supportHits = SUPPORT_PATTERNS.filter((re) => re.test(sentence)).length;
  if (contrastHits > 0 && contrastHits >= supportHits) return 'contrasting';
  if (supportHits > 0 && supportHits > contrastHits) return 'supporting';
  return 'mentioning';
}

function extractTargetMatchers(ev: EvidenceRecord): RegExp[] {
  const matchers: RegExp[] = [];
  if (ev.doi) {
    const cleanDoi = normalizeDoi(ev.doi) ?? ev.doi;
    const escaped = cleanDoi.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    matchers.push(new RegExp(escaped, 'i'));
  }
  const firstAuthor = ev.authors?.[0]?.trim();
  if (firstAuthor) {
    const parts = firstAuthor.split(/\s+/).filter(Boolean);
    const surname = parts[parts.length - 1]?.replace(/[^a-zA-Z-]/g, '');
    if (surname && surname.length >= 3) {
      const escapedSurname = surname.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (ev.publicationYear) {
        matchers.push(new RegExp(`\\b${escapedSurname}\\b[^.]{0,45}\\b${ev.publicationYear}\\b`, 'i'));
      } else {
        matchers.push(new RegExp(`\\b${escapedSurname}\\s+et\\s+al\\.?\\b`, 'i'));
      }
    }
  }
  // Distinct 4+ word title phrase (excluding generic stop phrases)
  const titleWords = (ev.title || '')
    .replace(/[^a-zA-Z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 4);
  if (titleWords.length >= 3) {
    const phrase = titleWords.slice(0, 4).join('\\s+');
    try {
      matchers.push(new RegExp(phrase, 'i'));
    } catch {
      // ignore invalid regex
    }
  }
  return matchers;
}

function splitIntoSentences(text: string): string[] {
  return text
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+(?=[A-Z0-9([])/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 25 && s.length <= 600);
}

/**
 * Computes Support / Contrast / Mention counts & excerpts for each evidence record
 * by analyzing citing relationships and cross-corpus excerpts.
 */
export function classifyCitationStanceAcrossCorpus(evidence: EvidenceRecord[]): EvidenceRecord[] {
  const corpusSentences = evidence.map((ev) => ({
    ev,
    sentences: splitIntoSentences(
      [ev.fullTextExcerpt || '', ev.rawSnippet || '', ...(ev.extractedFacts || [])].join(' '),
    ),
  }));

  return evidence.map((target) => {
    const matchers = extractTargetMatchers(target);
    let supporting = 0;
    let contrasting = 0;
    let mentioning = 0;
    const excerpts: CitationStanceExcerpt[] = [];

    for (const source of corpusSentences) {
      if (source.ev.id === target.id) continue;

      const isDirectGraphEdge = source.ev.citedFromEvidenceId === target.id;
      let matchedInSource = false;

      for (const sentence of source.sentences) {
        const mentionsTarget =
          matchers.some((re) => re.test(sentence)) ||
          sentence.includes(`[${target.id}]`) ||
          sentence.includes(target.id);
        if (!mentionsTarget) continue;

        matchedInSource = true;
        const stance = classifySentenceStance(sentence);
        if (stance === 'supporting') supporting += 1;
        else if (stance === 'contrasting') contrasting += 1;
        else mentioning += 1;

        excerpts.push({
          stance,
          fromTitle: source.ev.title,
          fromEvidenceId: source.ev.id,
          quote: sentence.slice(0, 220),
        });
        break; // count at most 1 stance excerpt per citing document
      }

      if (!matchedInSource && isDirectGraphEdge && source.sentences.length > 0) {
        const fallbackSentence = source.sentences[0];
        const stance = classifySentenceStance(fallbackSentence);
        if (stance === 'supporting') supporting += 1;
        else if (stance === 'contrasting') contrasting += 1;
        else mentioning += 1;

        excerpts.push({
          stance,
          fromTitle: source.ev.title,
          fromEvidenceId: source.ev.id,
          quote: fallbackSentence.slice(0, 220),
        });
      }
    }

    // Sort excerpts so contrasting appears first, then supporting, then mentioning
    const order: Record<CitationStance, number> = { contrasting: 0, supporting: 1, mentioning: 2 };
    excerpts.sort((a, b) => order[a.stance] - order[b.stance]);

    const citationStance: CitationStanceSummary = {
      supporting,
      contrasting,
      mentioning,
      excerpts: excerpts.slice(0, 5),
    };

    return {
      ...target,
      citationStance,
    };
  });
}

// ---------------------------------------------------------------------------
// Full-Manuscript Claim-Level NLI / Entailment Auditor
// ---------------------------------------------------------------------------

export interface AtomicClaimPair {
  sectionSlug: string;
  sectionTitle: string;
  claimText: string;
  evidenceId: string;
}

function slugifyHeading(heading: string): string {
  return (
    heading
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 64) || 'section'
  );
}

/**
 * Extracts atomic (claimText, evidenceId) pairs across 100% of a Markdown manuscript
 * without any 9,000-char or 16-source truncation.
 */
export function extractAtomicClaimsFromMarkdown(markdown: string): AtomicClaimPair[] {
  const lines = markdown.split(/\r?\n/);
  let currentHeading = 'Executive Overview';
  let currentSlug = 'executive-overview';
  let buffer: string[] = [];
  const pairs: AtomicClaimPair[] = [];
  const seenKeys = new Set<string>();

  const flushBuffer = () => {
    const paragraph = buffer.join(' ').trim();
    buffer = [];
    if (!paragraph || !/\[ev-\d+/i.test(paragraph)) return;

    // Split paragraph into sentences while preserving abbreviations reasonably
    const sentences = paragraph
      .split(/(?<=[.!?])\s+(?=[A-Z0-9"'(])/)
      .map((s) => s.trim())
      .filter(Boolean);

    for (const sentence of sentences) {
      const citationMatches = Array.from(sentence.matchAll(/\[(ev-\d+(?:\s*,\s*ev-\d+)*)\]/gi));
      if (citationMatches.length === 0) continue;

      const evIds = new Set<string>();
      for (const m of citationMatches) {
        for (const id of m[1].split(',').map((s) => s.trim().toLowerCase())) {
          if (/^ev-\d+$/.test(id)) evIds.add(id);
        }
      }

      const cleanClaim = sentence.replace(/\s+/g, ' ').slice(0, 360);
      for (const evidenceId of evIds) {
        const key = `${currentSlug}::${evidenceId}::${cleanClaim.slice(0, 80).toLowerCase()}`;
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        pairs.push({
          sectionSlug: currentSlug,
          sectionTitle: currentHeading,
          claimText: cleanClaim,
          evidenceId,
        });
      }
    }
  };

  let inFence = false;
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (/^```/.test(trimmed)) {
      inFence = !inFence;
      flushBuffer();
      continue;
    }
    if (inFence) continue;

    const headingMatch = trimmed.match(/^#{1,4}\s+(.+)$/);
    if (headingMatch) {
      flushBuffer();
      currentHeading = headingMatch[1].trim();
      currentSlug = slugifyHeading(currentHeading);
      continue;
    }

    if (!trimmed) {
      flushBuffer();
      continue;
    }

    buffer.push(trimmed.replace(/^[-*+]\s+/, ''));
  }
  flushBuffer();

  return pairs;
}

export interface FullManuscriptAuditSummary {
  total: number;
  verified: number;
  partiallySupported: number;
  contradicted: number;
  unsupported: number;
  unaudited: number;
}

export interface FullManuscriptAuditResult {
  checks: CitationCheck[];
  summary: FullManuscriptAuditSummary;
}

function summarizeChecks(checks: CitationCheck[]): FullManuscriptAuditSummary {
  const summary: FullManuscriptAuditSummary = {
    total: checks.length,
    verified: 0,
    partiallySupported: 0,
    contradicted: 0,
    unsupported: 0,
    unaudited: 0,
  };
  for (const c of checks) {
    if (c.verdict === 'verified') summary.verified += 1;
    else if (c.verdict === 'partially_supported') summary.partiallySupported += 1;
    else if (c.verdict === 'contradicted') summary.contradicted += 1;
    else if (c.verdict === 'unsupported') summary.unsupported += 1;
    else summary.unaudited += 1;
  }
  return summary;
}

function normalizeAuditVerdict(raw?: string): CitationVerdict {
  const v = String(raw || '')
    .trim()
    .toLowerCase();
  if (v === 'verified' || v === 'supported') return 'verified';
  if (v === 'partially_supported' || v === 'partial') return 'partially_supported';
  if (v === 'contradicted' || v === 'refuted') return 'contradicted';
  if (v === 'unsupported') return 'unsupported';
  return 'unaudited';
}

/**
 * Full-Manuscript Claim-Level NLI / Entailment Auditor.
 * Audits 100% of cited claims across every section in bounded batches.
 * NEVER rubber-stamps `verified` on LLM error — returns `unaudited` with explicit reason.
 */
export async function runFullManuscriptClaimAudit(params: {
  markdown: string;
  evidence: EvidenceRecord[];
  model: string;
  callModel: StructuredModelCaller;
  signal?: AbortSignal;
  auditorName?: string;
  maxClaimsPerBatch?: number;
  blockTier4Sources?: boolean;
}): Promise<FullManuscriptAuditResult> {
  const auditorName = params.auditorName || 'epistemic-auditor';
  const atomicClaims = extractAtomicClaimsFromMarkdown(params.markdown);
  const checkedAt = new Date().toISOString();

  if (atomicClaims.length === 0) {
    return { checks: [], summary: summarizeChecks([]) };
  }

  const evidenceById = new Map<string, EvidenceRecord>();
  for (const ev of params.evidence) {
    evidenceById.set(ev.id.toLowerCase(), ev);
  }

  const deterministicChecks: CitationCheck[] = [];
  const llmQueue: AtomicClaimPair[] = [];

  for (let i = 0; i < atomicClaims.length; i++) {
    const pair = atomicClaims[i];
    const ev = evidenceById.get(pair.evidenceId.toLowerCase());
    if (!ev) {
      deterministicChecks.push({
        id: `chk-${i + 1}`,
        sectionSlug: pair.sectionSlug,
        claimText: pair.claimText,
        evidenceId: pair.evidenceId,
        verdict: 'unsupported',
        auditor: auditorName,
        auditorNote: `Cited source [${pair.evidenceId}] does not exist in the session evidence ledger.`,
        checkedAt,
      });
      continue;
    }

    if (ev.isRetracted) {
      deterministicChecks.push({
        id: `chk-${i + 1}`,
        sectionSlug: pair.sectionSlug,
        claimText: pair.claimText,
        evidenceId: ev.id,
        verdict: 'contradicted',
        auditor: auditorName,
        auditorNote: `Cited source [${ev.id}] is RETRACTED${ev.retractionNote ? ` (${ev.retractionNote})` : ''}. Remove or replace this citation.`,
        checkedAt,
      });
      continue;
    }

    const tier = ev.epistemicTier ?? classifyEpistemicTier(ev).tier;
    if (params.blockTier4Sources && tier === 4) {
      deterministicChecks.push({
        id: `chk-${i + 1}`,
        sectionSlug: pair.sectionSlug,
        claimText: pair.claimText,
        evidenceId: ev.id,
        verdict: 'unsupported',
        auditor: auditorName,
        auditorNote: `Cited source [${ev.id}] is a blocked Tier-4 social/unverified source (${ev.epistemicTierReason || ev.url}).`,
        checkedAt,
      });
      continue;
    }

    llmQueue.push(pair);
  }

  const batchSize = Math.max(4, Math.min(20, params.maxClaimsPerBatch ?? 12));
  const batches: AtomicClaimPair[][] = [];
  for (let i = 0; i < llmQueue.length; i += batchSize) {
    batches.push(llmQueue.slice(i, i + batchSize));
  }

  const llmChecks: CitationCheck[] = [];
  let batchIdx = 0;

  async function processBatch(batch: AtomicClaimPair[], bIndex: number): Promise<CitationCheck[]> {
    if (params.signal?.aborted) {
      return batch.map((pair, idx) => ({
        id: `chk-b${bIndex}-${idx + 1}`,
        sectionSlug: pair.sectionSlug,
        claimText: pair.claimText,
        evidenceId: pair.evidenceId,
        verdict: 'unaudited',
        auditor: auditorName,
        auditorNote: 'Audit aborted before verification completed.',
        checkedAt,
      }));
    }

    const uniqueEvIds = Array.from(new Set(batch.map((p) => p.evidenceId.toLowerCase())));
    const sourcesContext = uniqueEvIds
      .map((id) => {
        const ev = evidenceById.get(id);
        if (!ev) return `[${id}] (missing)`;
        const excerpt = (ev.fullTextExcerpt || ev.rawSnippet || '').slice(0, 1400).replace(/\s+/g, ' ');
        const facts = (ev.extractedFacts || []).slice(0, 6).join(' | ');
        return `[${ev.id}] "${ev.title}" (${ev.venue || ev.url})\nExcerpt: ${excerpt}${facts ? `\nKey Facts: ${facts}` : ''}`;
      })
      .join('\n\n');

    const claimsPayload = batch
      .map((p, idx) => `${idx}: [${p.evidenceId}] (Section: ${p.sectionTitle}) "${p.claimText}"`)
      .join('\n');

    try {
      const res = await params.callModel({
        model: params.model,
        thinkingLevel: 'LOW',
        maxOutputTokens: 3200,
        signal: params.signal,
        systemInstruction: `You are a strict scientific NLI (Natural Language Inference) claim-entailment auditor.
For EVERY numbered (claim, cited evidence) pair, judge whether the provided evidence excerpt actually entails the claim.
Verdicts (MUST be one of these exact strings):
- "verified": The source excerpt directly entails the claim's numbers, entities, scope, and direction.
- "partially_supported": The source supports the general idea, but the claim drifts in scope, units, timeframe, certainty, or omits a key caveat.
- "contradicted": The source states the opposite or reports conflicting figures/findings.
- "unsupported": The source excerpt does not contain or mention this claim at all.
- "unaudited": Insufficient excerpt text to determine entailment.

Rules:
1. NEVER default to "verified" when uncertain.
2. Provide a concise, specific \`auditorNote\` quoting or contrasting the relevant evidence.
3. Return one entry per claim index \`claimIndex\`.`,
        contents: `Claims to Audit (${batch.length}):
${claimsPayload}

Cited Source Excerpts:
${sourcesContext}

Return JSON with \`results\` array.`,
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            results: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  claimIndex: { type: Type.INTEGER },
                  verdict: { type: Type.STRING },
                  auditorNote: { type: Type.STRING },
                },
                required: ['claimIndex', 'verdict', 'auditorNote'],
              },
            },
          },
          required: ['results'],
        },
      });

      const parsed = JSON.parse(res.text) as {
        results?: Array<{ claimIndex: number; verdict?: string; auditorNote?: string }>;
      };
      const byIndex = new Map<number, { verdict: CitationVerdict; auditorNote: string }>();
      for (const item of parsed.results ?? []) {
        if (typeof item.claimIndex === 'number') {
          byIndex.set(item.claimIndex, {
            verdict: normalizeAuditVerdict(item.verdict),
            auditorNote: (item.auditorNote || '').trim() || 'Evaluated by claim-level NLI auditor.',
          });
        }
      }

      return batch.map((pair, idx) => {
        const judged = byIndex.get(idx);
        if (!judged) {
          return {
            id: `chk-b${bIndex}-${idx + 1}`,
            sectionSlug: pair.sectionSlug,
            claimText: pair.claimText,
            evidenceId: pair.evidenceId,
            verdict: 'unaudited',
            auditor: res.usedModel || auditorName,
            auditorNote: 'Auditor response omitted this claim; marked unaudited (never rubber-stamped).',
            checkedAt,
          };
        }
        return {
          id: `chk-b${bIndex}-${idx + 1}`,
          sectionSlug: pair.sectionSlug,
          claimText: pair.claimText,
          evidenceId: pair.evidenceId,
          verdict: judged.verdict,
          auditor: res.usedModel || auditorName,
          auditorNote: judged.auditorNote,
          checkedAt,
        };
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return batch.map((pair, idx) => ({
        id: `chk-b${bIndex}-${idx + 1}`,
        sectionSlug: pair.sectionSlug,
        claimText: pair.claimText,
        evidenceId: pair.evidenceId,
        verdict: 'unaudited',
        auditor: auditorName,
        auditorNote: `Audit call failed (${msg.slice(0, 120)}); marked unaudited.`,
        checkedAt,
      }));
    }
  }

  // Run batches with bounded concurrency of 2
  const concurrency = Math.min(2, batches.length);
  const resultsPerBatch: CitationCheck[][] = new Array(batches.length);

  async function batchWorker() {
    while (batchIdx < batches.length) {
      const current = batchIdx++;
      resultsPerBatch[current] = await processBatch(batches[current], current + 1);
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => batchWorker()));

  for (const batchResult of resultsPerBatch) {
    if (batchResult) llmChecks.push(...batchResult);
  }

  const allChecks = [...deterministicChecks, ...llmChecks];
  return {
    checks: allChecks,
    summary: summarizeChecks(allChecks),
  };
}
