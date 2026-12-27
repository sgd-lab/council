import type {
  CitationStanceSummary,
  EpistemicTier,
  EpistemicTierLabel,
  EvidenceRecord,
} from '../src/council/types';
import { normalizeDoi } from '../src/council/academicGraph';
import { getPoliteUserAgent } from './academicSearch';
import type { StructuredModelCaller } from './scholarlyPipeline';
import {
  extractClaimsFromMarkdown,
  formatRetractionWatchNote,
  getDefaultRetractionWatchIndex,
  normalizePmid,
  runHybridClaimVerification,
  verifyPubMedRetractionAndErratum,
  type EvidenceChunkLoader,
  type GranularCitationCheck,
  type GranularVerdict,
  type RetractionWatchIndex,
} from './verification';

export {
  createLibraryChunkLoader,
  createRetractionWatchIndex,
  detectFactualSignals,
  evaluateClaimLocally,
  extractClaimsFromMarkdown,
  extractNumericMentions,
  formatRetractionWatchNote,
  getDefaultRetractionWatchIndex,
  linearizeTable,
  loadRetractionWatchFromCsv,
  loadRetractionWatchFromFile,
  loadRetractionWatchFromJson,
  mapGranularToLegacyVerdict,
  normalizeGranularVerdict,
  normalizePmid,
  parseCsvTablesFromText,
  parseMarkdownTablesFromText,
  parsePubMedRetractionXml,
  RetractionWatchIndex,
  retrieveEvidenceContextForClaim,
  runHybridClaimVerification,
  splitIntoSentences,
  verifyPubMedRetractionAndErratum,
  type EvidenceChunkLoader,
  type ExtractedClaim,
  type GranularCitationCheck,
  type GranularVerdict,
  type LoadedDocumentSource,
  type LocalVerificationAssessment,
  type PubMedRetractionCheckResult,
  type RetrievedChunk,
  type RetrievedEvidenceContext,
  type RetrievedTable,
  type RetractionWatchEntry,
  type VerificationPath,
} from './verification';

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

const TIER1_DOMAIN_SET = new Set(TIER1_PUBLISHERS_AND_DOMAINS);
const TIER2_DOMAIN_SET = new Set(TIER2_PREPRINT_AND_THINKTANK_DOMAINS);
const TIER3_DOMAIN_SET = new Set(TIER3_PRESS_AND_TRADE_DOMAINS);
const TIER4_DOMAIN_SET = new Set(TIER4_SOCIAL_AND_BLOG_DOMAINS);

const PREPRINT_VENUE_RE = /\b(preprint|working paper|arxiv|biorxiv|medrxiv|ssrn)\b/i;
const OFFICIAL_INSTITUTION_TLD_RE = /\.(gov|edu|mil|int)$|\.gov\.[a-z]{2}$|\.ac\.[a-z]{2}$/;
const SOCIAL_FALLBACK_RE = /\b(reddit|facebook post|tweet|blog post|forum thread)\b/i;
const SIMPLE_ASCII_HOST_RE = /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/;

function parseUrlHostAndPath(url: string): { hostname: string; pathname: string } {
  if (!url || url.indexOf(':') === -1) {
    return { hostname: '', pathname: '' };
  }

  let hostStart = -1;
  if (url.startsWith('https://')) {
    hostStart = 8;
  } else if (url.startsWith('http://')) {
    hostStart = 7;
  }

  if (hostStart !== -1) {
    let hostEnd = url.length;
    for (let i = hostStart; i < url.length; i += 1) {
      const ch = url.charCodeAt(i);
      if (ch === 47 || ch === 63 || ch === 35) {
        hostEnd = i;
        break;
      }
      if (ch <= 32 || ch >= 127 || ch === 58 || ch === 64 || ch === 91 || ch === 92 || ch === 37) {
        hostStart = -1;
        break;
      }
    }
    if (hostStart !== -1 && hostEnd > hostStart) {
      const rawAuthority = url.slice(hostStart, hostEnd);
      if (SIMPLE_ASCII_HOST_RE.test(rawAuthority) && !rawAuthority.includes('--')) {
        const lowerHost = rawAuthority.toLowerCase();
        const hostname = lowerHost.startsWith('www.') ? lowerHost.slice(4) : lowerHost;
        if (hostname !== 'linkedin.com') {
          return { hostname, pathname: '' };
        }
      }
    }
  }

  try {
    const parsed = new URL(url);
    const rawHost = parsed.hostname.toLowerCase();
    const hostname = rawHost.startsWith('www.') ? rawHost.slice(4) : rawHost;
    return { hostname, pathname: parsed.pathname };
  } catch {
    return { hostname: '', pathname: '' };
  }
}

function matchesDomainSet(hostname: string, domainSet: ReadonlySet<string>): boolean {
  if (!hostname) return false;
  if (domainSet.has(hostname)) return true;
  let dotIdx = hostname.indexOf('.');
  while (dotIdx !== -1) {
    if (domainSet.has(hostname.slice(dotIdx + 1))) return true;
    dotIdx = hostname.indexOf('.', dotIdx + 1);
  }
  return false;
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
  classificationKind?: 'user_unclassified';
}

export function classifyEpistemicTier(
  evidence: Pick<
    EvidenceRecord,
    'url' | 'title' | 'venue' | 'doi' | 'arxivId' | 'pmid' | 'provider' | 'rawSnippet'
  >,
): EpistemicTierClassification {
  const url = (evidence.url || '').trim();
  const { hostname, pathname } = parseUrlHostAndPath(url);
  const isLinkedInFeedOrPost =
    hostname === 'linkedin.com' &&
    (() => {
      const pathLower = pathname.toLowerCase();
      return pathLower.startsWith('/posts') || pathLower.startsWith('/feed');
    })();

  if (
    matchesDomainSet(hostname, TIER4_DOMAIN_SET) ||
    isLinkedInFeedOrPost ||
    hostname.includes('.blogspot.') ||
    hostname.includes('.wordpress.')
  ) {
    return {
      tier: 4,
      label: EPISTEMIC_TIER_LABELS[4],
      reason: `Social media or unverified blog domain (${hostname || 'unverified source'}).`,
    };
  }

  const preprintDoi = evidence.doi ? isPreprintDoi(evidence.doi) : false;

  if (
    evidence.provider === 'arxiv' ||
    Boolean(evidence.arxivId) ||
    preprintDoi ||
    matchesDomainSet(hostname, TIER2_DOMAIN_SET) ||
    PREPRINT_VENUE_RE.test(evidence.venue || '')
  ) {
    const reason =
      evidence.arxivId || evidence.provider === 'arxiv' || hostname.includes('arxiv')
        ? 'Preprint repository (arXiv / non-peer-reviewed preprint).'
        : preprintDoi
          ? `Preprint DOI (${evidence.doi}).`
          : `Preprint, working paper, or institutional think-tank (${hostname || evidence.venue || 'working paper'}).`;
    return {
      tier: 2,
      label: EPISTEMIC_TIER_LABELS[2],
      reason,
    };
  }

  const isOfficialInstitutionHost = hostname ? OFFICIAL_INSTITUTION_TLD_RE.test(hostname) : false;

  if (
    evidence.provider === 'pubmed' ||
    Boolean(evidence.pmid) ||
    (Boolean(evidence.doi) && !preprintDoi) ||
    evidence.provider === 'crossref' ||
    evidence.provider === 'openalex' ||
    matchesDomainSet(hostname, TIER1_DOMAIN_SET) ||
    isOfficialInstitutionHost
  ) {
    const reason = evidence.pmid
      ? `PubMed-indexed peer-reviewed literature (PMID ${evidence.pmid}).`
      : evidence.doi
        ? `Peer-reviewed DOI-indexed publication (${evidence.doi}).`
        : isOfficialInstitutionHost
          ? `Official institutional / government / academic domain (${hostname}).`
          : `Recognized peer-reviewed publisher or primary repository (${hostname || evidence.venue || evidence.provider}).`;
    return {
      tier: 1,
      label: EPISTEMIC_TIER_LABELS[1],
      reason,
    };
  }

  if (evidence.provider === 'vault_rag') {
    return {
      tier: 3,
      label: EPISTEMIC_TIER_LABELS[3],
      reason: 'User-uploaded library document (user_unclassified: lacks verified peer-reviewed DOI or journal metadata).',
      classificationKind: 'user_unclassified',
    };
  }

  if (matchesDomainSet(hostname, TIER3_DOMAIN_SET)) {
    return {
      tier: 3,
      label: EPISTEMIC_TIER_LABELS[3],
      reason: `Reputable journalism or technical trade publication (${hostname}).`,
    };
  }

  if (
    !hostname &&
    SOCIAL_FALLBACK_RE.test(`${evidence.title} ${evidence.rawSnippet.slice(0, 180)}`)
  ) {
    return {
      tier: 4,
      label: EPISTEMIC_TIER_LABELS[4],
      reason: 'Unverified social or forum post without primary citation metadata.',
    };
  }

  return {
    tier: 3,
    label: EPISTEMIC_TIER_LABELS[3],
    reason: hostname
      ? `General web / industry source (${hostname}).`
      : 'General web / secondary source.',
  };
}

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

export async function verifyDoiRetractionAndCrossmark(
  rawDoi: string,
  options?: {
    fetchImpl?: typeof fetch;
    signal?: AbortSignal;
    timeoutMs?: number;
    retractionWatchIndex?: RetractionWatchIndex;
  },
): Promise<RetractionCheckResult> {
  const doi = normalizeDoi(rawDoi);
  if (!doi) {
    return { doi: rawDoi, crossmarkChecked: false, isRetracted: false };
  }

  const rwIndex = options?.retractionWatchIndex ?? getDefaultRetractionWatchIndex();
  const rwHit = rwIndex.lookup({ doi });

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

  const checked = Boolean(crossref || openalex || rwHit);
  const notes: string[] = [];
  let isRetracted = false;

  if (rwHit) {
    isRetracted = true;
    notes.push(formatRetractionWatchNote(rwHit));
  }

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

export async function verifyRetractionsForEvidence(
  evidence: EvidenceRecord[],
  options?: {
    fetchImpl?: typeof fetch;
    signal?: AbortSignal;
    concurrency?: number;
    timeoutMs?: number;
    retractionWatchIndex?: RetractionWatchIndex;
  },
): Promise<{ evidence: EvidenceRecord[]; checkedCount: number; retractedCount: number }> {
  const concurrency = Math.max(1, Math.min(6, options?.concurrency ?? 4));
  const rwIndex = options?.retractionWatchIndex ?? getDefaultRetractionWatchIndex();
  const updated = [...evidence];
  const targets: number[] = [];

  for (let i = 0; i < updated.length; i++) {
    const ev = updated[i];
    const hasIdentifier = Boolean(ev.doi || normalizePmid(ev.pmid));
    if (hasIdentifier && !ev.crossmarkChecked) {
      targets.push(i);
    }
  }

  let cursor = 0;
  let checkedCount = 0;

  async function worker() {
    while (cursor < targets.length) {
      if (options?.signal?.aborted) break;
      const idx = targets[cursor++];
      const ev = updated[idx];
      const pmid = normalizePmid(ev.pmid);
      const notes: string[] = [];
      let checked = false;
      let isRetracted = Boolean(ev.isRetracted);

      const rwHit = rwIndex.lookup({ doi: ev.doi, pmid });
      if (rwHit) {
        checked = true;
        isRetracted = true;
        notes.push(formatRetractionWatchNote(rwHit));
      }

      if (ev.doi) {
        const res = await verifyDoiRetractionAndCrossmark(ev.doi, {
          fetchImpl: options?.fetchImpl,
          signal: options?.signal,
          timeoutMs: options?.timeoutMs,
          retractionWatchIndex: rwIndex,
        });
        if (res.crossmarkChecked) checked = true;
        if (res.isRetracted) isRetracted = true;
        if (res.retractionNote) notes.push(res.retractionNote);
      }

      if (pmid && (!ev.doi || !isRetracted)) {
        const pmRes = await verifyPubMedRetractionAndErratum(pmid, {
          fetchImpl: options?.fetchImpl,
          signal: options?.signal,
          timeoutMs: options?.timeoutMs,
        });
        if (pmRes.checked) checked = true;
        if (pmRes.isRetracted) isRetracted = true;
        if (pmRes.note) notes.push(pmRes.note);
      }

      if (checked) {
        checkedCount += 1;
      }

      const mergedNote =
        notes.length > 0
          ? Array.from(new Set(notes)).join('; ')
          : ev.retractionNote;

      updated[idx] = {
        ...ev,
        crossmarkChecked: ev.crossmarkChecked || checked,
        isRetracted,
        retractionNote: mergedNote,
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

export type CitationStanceAuditStatus = 'unaudited' | 'verified_nli' | 'verified_external';

export interface AuditedCitationStanceSummary extends CitationStanceSummary {
  status: CitationStanceAuditStatus;
  note?: string;
}

function isVerifiedCitationStance(
  stance: EvidenceRecord['citationStance'],
): stance is AuditedCitationStanceSummary {
  if (!stance) return false;
  const status = (stance as AuditedCitationStanceSummary).status;
  return status === 'verified_nli' || status === 'verified_external';
}

export function classifyCitationStanceAcrossCorpus(evidence: EvidenceRecord[]): EvidenceRecord[] {
  return evidence.map((target) => {
    if (isVerifiedCitationStance(target.citationStance)) {
      return target;
    }
    const unauditedStance: AuditedCitationStanceSummary = {
      supporting: 0,
      contrasting: 0,
      mentioning: 0,
      excerpts: [],
      status: 'unaudited',
      note: 'Citation stance is unaudited without verified NLI or external stance data.',
    };
    return {
      ...target,
      citationStance: unauditedStance,
    };
  });
}

export interface AtomicClaimPair {
  sectionSlug: string;
  sectionTitle: string;
  claimText: string;
  evidenceId: string;
}

export function extractAtomicClaimsFromMarkdown(markdown: string): AtomicClaimPair[] {
  return extractClaimsFromMarkdown(markdown, { includeUncited: false }).map((claim) => ({
    sectionSlug: claim.sectionSlug,
    sectionTitle: claim.sectionTitle,
    claimText: claim.claimText,
    evidenceId: claim.evidenceId,
  }));
}

export interface FullManuscriptAuditSummary {
  total: number;
  verified: number;
  partiallySupported: number;
  contradicted: number;
  unsupported: number;
  unaudited: number;
  uncitedClaims: number;
  fastPathResolved: number;
  llmEscalated: number;
  granularBreakdown: Record<GranularVerdict, number>;
}

export interface FullManuscriptAuditResult {
  checks: GranularCitationCheck[];
  summary: FullManuscriptAuditSummary;
  usedModel: string;
  durationMs: number;
  thinkingText?: string;
}

function summarizeChecks(
  checks: GranularCitationCheck[],
  fastPathResolved: number,
  llmEscalated: number,
): FullManuscriptAuditSummary {
  const granularBreakdown: Record<GranularVerdict, number> = {
    supported: 0,
    numeric_mismatch: 0,
    scope_overclaim: 0,
    contradicted: 0,
    unsupported: 0,
    retracted: 0,
    uncited_claim: 0,
    unaudited: 0,
  };

  const summary: FullManuscriptAuditSummary = {
    total: checks.length,
    verified: 0,
    partiallySupported: 0,
    contradicted: 0,
    unsupported: 0,
    unaudited: 0,
    uncitedClaims: 0,
    fastPathResolved,
    llmEscalated,
    granularBreakdown,
  };

  for (const c of checks) {
    granularBreakdown[c.granularVerdict] += 1;
    if (c.granularVerdict === 'uncited_claim') summary.uncitedClaims += 1;
    if (c.verdict === 'verified') summary.verified += 1;
    else if (c.verdict === 'partially_supported') summary.partiallySupported += 1;
    else if (c.verdict === 'contradicted') summary.contradicted += 1;
    else if (c.verdict === 'unsupported') summary.unsupported += 1;
    else summary.unaudited += 1;
  }

  return summary;
}

export async function runFullManuscriptClaimAudit(params: {
  markdown: string;
  evidence: EvidenceRecord[];
  model: string;
  callModel: StructuredModelCaller;
  signal?: AbortSignal;
  auditorName?: string;
  maxClaimsPerBatch?: number;
  blockTier4Sources?: boolean;
  boardSeq?: number;
  includeUncitedClaims?: boolean;
  enableLocalFastPath?: boolean;
  chunkLoader?: EvidenceChunkLoader;
  maxContextChars?: number;
  producingModel?: string;
  auditorModel?: string;
}): Promise<FullManuscriptAuditResult> {
  const startedAt = Date.now();
  const auditorName = params.auditorName || 'epistemic-auditor';
  const extractedClaims = extractClaimsFromMarkdown(params.markdown, {
    includeUncited: params.includeUncitedClaims ?? true,
  });
  const checkedAt = new Date().toISOString();

  if (extractedClaims.length === 0) {
    return {
      checks: [],
      summary: summarizeChecks([], 0, 0),
      usedModel: params.model,
      durationMs: Date.now() - startedAt,
    };
  }

  const evidenceById = new Map<string, EvidenceRecord>();
  for (const ev of params.evidence) {
    evidenceById.set(ev.id.toLowerCase(), ev);
  }

  const hybrid = await runHybridClaimVerification({
    claims: extractedClaims,
    evidenceById,
    model: params.model,
    callModel: params.callModel,
    auditorName,
    checkedAt,
    signal: params.signal,
    maxClaimsPerBatch: params.maxClaimsPerBatch,
    blockTier4Sources: params.blockTier4Sources,
    classifyTier: (ev) => classifyEpistemicTier(ev).tier,
    chunkLoader: params.chunkLoader,
    enableLocalFastPath: params.enableLocalFastPath ?? true,
    maxContextChars: params.maxContextChars,
    producingModel: params.producingModel,
    auditorModel: params.auditorModel ?? params.model,
  });

  const allChecks = hybrid.checks.map((check) =>
    params.boardSeq !== undefined ? { ...check, boardSeq: params.boardSeq } : check,
  );

  return {
    checks: allChecks,
    summary: summarizeChecks(allChecks, hybrid.fastPathResolved, hybrid.llmEscalated),
    usedModel: hybrid.usedModel,
    durationMs: Date.now() - startedAt,
    ...(hybrid.thinkingParts.length > 0 ? { thinkingText: hybrid.thinkingParts.join('\n\n') } : {}),
  };
}
