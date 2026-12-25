import { performance } from 'node:perf_hooks';
import { z } from 'zod';
import { getProviderFromModelId } from '../../src/council/modelCapabilities';
import {
  buildTermMatcherRegex,
  buildTermVariants,
  escapeRegExp,
  scanDraftForTermDrift,
  suggestConstructTermsFromMarkdown,
  type ScanDraftForTermDriftOptions,
} from '../../src/council/termDriftScanner';
import {
  TermCompatibilitySchema,
  type TermCompatibility,
  type TermDriftWarning,
  type TermSourceDefinition,
  type TrackedTerm,
  type TrackedTermWithSources,
} from '../../src/council/termDriftTypes';
import type { CouncilSession, EvidenceRecord } from '../../src/council/types';
import { isAirGapEnabled } from '../airGapGuard';
import {
  getLibraryDocumentDetail,
  hybridSearchLibrary,
  listLibraryDocuments,
  type LibrarySearchHit,
} from '../libraryDb';
import { isLlmProviderConfigured } from '../llmProviderClient';
import {
  createTermSourceDefId,
  findTrackedTermBySessionAndName,
  getTrackedTermById,
  listTrackedTermsBySession,
  replaceTermSourceDefinitions,
  updateTrackedTermCanonical,
  upsertTrackedTerm,
} from '../termDriftDb';
import { FAST_MODEL } from './engineUtils';
import {
  computeStableHash,
  FeatureAbortError,
  featureRuntime,
  isAbortError,
  mapWithConcurrency,
  type FeatureRuntime,
} from './featureRuntime';
import { callStructuredJsonWithReliability } from './modelGateway';

export {
  buildTermMatcherRegex,
  buildTermVariants,
  scanDraftForTermDrift,
  suggestConstructTermsFromMarkdown,
};

export const TERM_DRIFT_ENGINE_VERSION = 'term-drift-v1';
const EXTRACTION_CONCURRENCY = 4;
const MAX_SOURCES_PER_TERM = 30;
const MAX_PASSAGES_PER_SOURCE = 4;
const MAX_PASSAGE_CHARS = 1_400;

export interface RetrievedTermPassage {
  docId: string;
  citationLabel: string;
  text: string;
  page: number | null;
  score: number;
  sourceKind: 'vault' | 'evidence';
}

export interface TermDriftEngineDependencies {
  runtime?: FeatureRuntime;
  searchLibrary?: typeof hybridSearchLibrary;
  listLibraryDocs?: typeof listLibraryDocuments;
  getLibraryDoc?: typeof getLibraryDocumentDetail;
  callStructuredLlm?: typeof callStructuredJsonWithReliability;
  isProviderReady?: (modelId: string) => boolean;
}

const LlmTermDefinitionSchema = z.object({
  definitionText: z.string().trim().max(1800).default(''),
  measurementInstrument: z.string().trim().max(320).default(''),
  quote: z.string().trim().max(1800).default(''),
  page: z.number().int().positive().nullable().optional(),
});

const LlmCompatibilitySchema = z.object({
  compatibility: TermCompatibilitySchema,
  rationale: z.string().trim().max(400).optional(),
});

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new FeatureAbortError('Term drift operation aborted.');
  }
}

function resolveModelAndProviderReady(
  requestedModelId: string | undefined,
  session: CouncilSession | null,
  offlineOnly: boolean | undefined,
  deps?: TermDriftEngineDependencies,
): { modelId: string; canUseLlm: boolean } {
  const modelId = requestedModelId?.trim() || session?.defaultModel?.trim() || FAST_MODEL;
  if (offlineOnly || isAirGapEnabled()) {
    return { modelId, canUseLlm: false };
  }
  if (deps?.isProviderReady) {
    return { modelId, canUseLlm: deps.isProviderReady(modelId) };
  }
  const provider = getProviderFromModelId(modelId);
  return { modelId, canUseLlm: isLlmProviderConfigured(provider) };
}

function extractEvidenceYear(ev: EvidenceRecord): string | null {
  const fromDate = ev.publishedDate?.match(/\b(19|20)\d{2}\b/)?.[0];
  if (fromDate) return fromDate;
  return ev.title?.match(/\b(19|20)\d{2}\b/)?.[0] ?? null;
}

function formatCitationLabelFromEvidence(ev: EvidenceRecord, index: number): string {
  const ordMatch = ev.id.match(/(\d+)$/);
  const numTag = ordMatch ? `[${ordMatch[1]}]` : `[${index + 1}]`;
  const year = extractEvidenceYear(ev);
  const yearPart = year ? ` (${year})` : '';
  const authors = ev.authors?.filter(Boolean) ?? [];
  if (authors.length > 0) {
    const first = authors[0].trim();
    const surname = first.includes(',')
      ? first.split(',')[0].trim()
      : first.split(/\s+/).slice(-1)[0] ?? first;
    const authorPart = authors.length > 1 ? `${surname} et al.` : surname;
    return `${authorPart}${yearPart} ${numTag}`;
  }
  const cleanTitle = (ev.title || ev.id).trim().slice(0, 56);
  return `${cleanTitle}${yearPart} ${numTag}`;
}

function formatCitationLabelFromVaultDoc(
  docTitle: string,
  authors: string[] | undefined,
  year: number | null | undefined,
  fallbackId: string,
): string {
  if (authors && authors.length > 0) {
    const first = authors[0].trim();
    const surname = first.includes(',')
      ? first.split(',')[0].trim()
      : first.split(/\s+/).slice(-1)[0] ?? first;
    const authorPart = authors.length > 1 ? `${surname} et al.` : surname;
    return year ? `${authorPart} (${year})` : authorPart;
  }
  const title = (docTitle || fallbackId).trim().slice(0, 68);
  return year ? `${title} (${year})` : title;
}

// ── Passage Retrieval (BM25 + Regex Pre-Filter) ─────────────────────────────

export function retrieveTermPassagesForSession(params: {
  sessionId: string;
  term: string;
  session: CouncilSession | null;
  deps?: TermDriftEngineDependencies;
}): Map<string, { docId: string; citationLabel: string; passages: RetrievedTermPassage[] }> {
  const { sessionId, term, session, deps } = params;
  const termRegex = buildTermMatcherRegex(term, false);
  const grouped = new Map<
    string,
    { docId: string; citationLabel: string; passages: RetrievedTermPassage[] }
  >();
  if (!termRegex) return grouped;

  const searchLib = deps?.searchLibrary ?? hybridSearchLibrary;
  const listDocs = deps?.listLibraryDocs ?? listLibraryDocuments;
  const getDoc = deps?.getLibraryDoc ?? getLibraryDocumentDetail;

  const variants = buildTermVariants(term);
  const bm25Query = [term.trim(), ...variants.slice(0, 4), 'defined operationalized scale measure']
    .filter(Boolean)
    .join(' ');

  // Map vaultDocId -> EvidenceRecord for crisp citation labels matching `[n]` in the draft
  const evidenceByVaultDocId = new Map<string, { ev: EvidenceRecord; index: number }>();
  const evidenceList = session?.evidence ?? [];
  evidenceList.forEach((ev, idx) => {
    if (ev.vaultDocId) {
      evidenceByVaultDocId.set(ev.vaultDocId, { ev, index: idx });
    }
  });

  const scopedVaultDocIds = new Set<string>();
  for (const ev of evidenceList) {
    if (ev.vaultDocId) scopedVaultDocIds.add(ev.vaultDocId);
  }
  try {
    const councilDocs = listDocs({ councilId: sessionId });
    for (const d of councilDocs) {
      scopedVaultDocIds.add(d.id);
    }
  } catch {
    // Vault DB may be empty/uninitialized in unit tests
  }

  const addPassage = (passage: RetrievedTermPassage) => {
    const cleanText = passage.text.replace(/\s+/g, ' ').trim();
    if (!cleanText || !termRegex.test(cleanText)) return;
    const boundedText = cleanText.slice(0, MAX_PASSAGE_CHARS);

    const existing = grouped.get(passage.docId) ?? {
      docId: passage.docId,
      citationLabel: passage.citationLabel,
      passages: [],
    };
    const isDuplicate = existing.passages.some(
      (p) => p.text.slice(0, 120).toLowerCase() === boundedText.slice(0, 120).toLowerCase(),
    );
    if (!isDuplicate) {
      existing.passages.push({ ...passage, text: boundedText });
      existing.passages.sort((a, b) => b.score - a.score);
      if (existing.passages.length > MAX_PASSAGES_PER_SOURCE) {
        existing.passages.length = MAX_PASSAGES_PER_SOURCE;
      }
    }
    grouped.set(passage.docId, existing);
  };

  // 1. BM25 / hybrid search across scoped vault chunks (never scans unrelated chunks)
  if (scopedVaultDocIds.size > 0) {
    try {
      const searchResult = searchLib({
        query: bm25Query,
        scopedDocIds: Array.from(scopedVaultDocIds),
        topK: 30,
        minScore: 0.01,
      });

      const docMetaCache = new Map<
        string,
        { title: string; authors?: string[]; year?: number | null }
      >();

      const resolveVaultLabel = (hit: LibrarySearchHit): string => {
        const linkedEv = evidenceByVaultDocId.get(hit.docId);
        if (linkedEv) {
          return formatCitationLabelFromEvidence(linkedEv.ev, linkedEv.index);
        }
        let meta = docMetaCache.get(hit.docId);
        if (!meta) {
          try {
            const detail = getDoc(hit.docId);
            meta = {
              title: detail?.title || hit.docTitle || hit.docId,
              authors: detail?.authors,
              year: detail?.year ?? null,
            };
          } catch {
            meta = { title: hit.docTitle || hit.docId };
          }
          docMetaCache.set(hit.docId, meta);
        }
        return formatCitationLabelFromVaultDoc(meta.title, meta.authors, meta.year, hit.docId);
      };

      for (const hit of searchResult.hits) {
        if (!termRegex.test(hit.text)) continue;
        addPassage({
          docId: hit.docId,
          citationLabel: resolveVaultLabel(hit),
          text: hit.text,
          page: hit.pageNumber ?? null,
          score: Number.isFinite(hit.score) ? hit.score + 0.5 : 0.8,
          sourceKind: 'vault',
        });
      }
    } catch {
      // Fall back gracefully to evidence snippets if vault FTS is unavailable
    }
  }

  // 2. Regex pre-filter across session evidence snippets (web/academic search records & linked PDF excerpts)
  evidenceList.forEach((ev, idx) => {
    const candidateText = [
      ev.rawSnippet,
      ev.fullTextExcerpt,
      ...(ev.extractedFacts ?? []),
      ev.title,
    ]
      .filter(Boolean)
      .join('. ');
    if (!candidateText || !termRegex.test(candidateText)) return;
    const docId = ev.vaultDocId || ev.id;
    const bestText =
      ev.fullTextExcerpt && termRegex.test(ev.fullTextExcerpt)
        ? ev.fullTextExcerpt.trim()
        : ev.rawSnippet?.trim() || candidateText;
    addPassage({
      docId,
      citationLabel: formatCitationLabelFromEvidence(ev, idx),
      text: bestText,
      page: ev.vaultPageNumber ?? null,
      score: 0.65,
      sourceKind: 'evidence',
    });
  });

  // Bound total sources processed
  if (grouped.size > MAX_SOURCES_PER_TERM) {
    const sorted = Array.from(grouped.entries())
      .sort((a, b) => (b[1].passages[0]?.score ?? 0) - (a[1].passages[0]?.score ?? 0))
      .slice(0, MAX_SOURCES_PER_TERM);
    return new Map(sorted);
  }

  return grouped;
}

// ── Deterministic Scholarly Definition & Instrument Extractor ───────────────

const KNOWN_INSTRUMENT_PATTERNS: ReadonlyArray<{ regex: RegExp; canonicalName?: string }> = [
  { regex: /\bCD-RISC(?:-\d+)?\b/i },
  { regex: /\bConnor[-\s]Davidson\s+Resilience\s+Scale(?:\s*\([^)]+\))?\b/i },
  { regex: /\bBrief\s+Resilience\s+Scale(?:\s*\(BRS\))?\b/i },
  { regex: /\bBRS(?:-\d+)?\b/ },
  { regex: /\bRSA\b(?=\s*(?:scale|resilience|score|measure|inventory))/i },
  { regex: /\bEgo[-\s]Resilienc(?:y|e)\s+Scale(?:\s*\(ER\d+\))?\b/i },
  { regex: /\bMaslach\s+Burnout\s+Inventory(?:\s*\(MBI(?:-[A-Z]+)?\))?\b/i },
  { regex: /\bMBI(?:-[A-Z]{2,4})?\b/ },
  { regex: /\bOldenburg\s+Burnout\s+Inventory(?:\s*\(OLBI\))?\b/i },
  { regex: /\bOLBI\b/ },
  { regex: /\bCopenhagen\s+Burnout\s+Inventory(?:\s*\(CBI\))?\b/i },
  { regex: /\bPHQ-\d+\b/i },
  { regex: /\bGAD-\d+\b/i },
  { regex: /\bPSS-\d+\b/i },
  { regex: /\bPerceived\s+Stress\s+Scale(?:\s*\(PSS(?:-\d+)?\))?\b/i },
  { regex: /\bPSQI\b/ },
  { regex: /\bPittsburgh\s+Sleep\s+Quality\s+Index\b/i },
  { regex: /\bISI\b(?=\s*(?:score|scale|insomnia|index))/i },
  { regex: /\bInsomnia\s+Severity\s+Index(?:\s*\(ISI\))?\b/i },
  { regex: /\bCES-D(?:-\d+)?\b/i },
  { regex: /\bBDI(?:-II)?\b/ },
  { regex: /\bWHO-5\b/i },
  { regex: /\bSF-(?:12|36)\b/i },
  { regex: /\bPANAS\b/ },
  { regex: /\bMMSE\b/ },
  { regex: /\bMoCA\b/ },
  { regex: /\bActigraph(?:y|ic)?\b/i },
  { regex: /\bPolysomnograph(?:y|ic)?(?:\s*\(PSG\))?\b/i },
  { regex: /\bCortisol\s+(?:assay|biomarker|slope|awakening\s+response)\b/i },
  { regex: /\bHRV\b(?=\s*(?:measure|index|metric|variability|monitor))/i },
];

const GENERIC_INSTRUMENT_REGEX =
  /\b([A-Z][A-Za-z0-9-]+(?:\s+[A-Z][A-Za-z0-9-]+){0,4}\s+(?:Scale|Inventory|Index|Questionnaire|Checklist|Schedule|Battery|Assessment|Test|Instrument|Subscale|Measure)(?:\s*\([A-Z0-9-]{2,12}\))?)\b/;

const MEASURED_BY_REGEX =
  /(?:measured|assessed|evaluated|quantified|operationalized|indexed|scored)\s+(?:by|using|via|with|through)\s+(?:the\s+)?([^.;,\n]{3,90})/i;

export function extractMeasurementInstrumentHeuristic(text: string): string {
  for (const { regex } of KNOWN_INSTRUMENT_PATTERNS) {
    const m = text.match(regex);
    if (m && m[0]) return m[0].trim();
  }
  const generic = text.match(GENERIC_INSTRUMENT_REGEX);
  if (generic && generic[1]) {
    return generic[1].trim().slice(0, 120);
  }
  const measured = text.match(MEASURED_BY_REGEX);
  if (measured && measured[1]) {
    const cleaned = measured[1]
      .replace(/\s+(?:in|among|across|at|over|during|for)\s+.*$/i, '')
      .trim();
    if (cleaned.length >= 3 && cleaned.length <= 100) {
      return cleaned;
    }
  }
  return '';
}

function splitCleanSentences(text: string): string[] {
  return text
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+(?=[A-Z0-9("'])/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export function extractSourceDefinitionDeterministic(
  term: string,
  passages: ReadonlyArray<RetrievedTermPassage>,
): {
  definitionText: string;
  measurementInstrument: string;
  quote: string;
  page: number | null;
} {
  const termRegex = buildTermMatcherRegex(term, false);
  const defCueRegex =
    /\b(?:is\s+defined\s+as|defined\s+(?:here\s+)?as|define[sd]?\s+[^.]{0,40}\s+as|conceptualized\s+as|operationalized\s+as|refers?\s+to|denotes?|characterized\s+(?:by|as)|understood\s+as|framed\s+as|treated\s+as|measured\s+(?:as|by|via|using))\b/i;

  let bestDefSentence = '';
  let bestDefScore = -1;
  let bestDefPage: number | null = passages[0]?.page ?? null;
  let bestInstrument = '';
  let fallbackQuote = '';
  let fallbackPage: number | null = passages[0]?.page ?? null;

  for (const p of passages) {
    const sentences = splitCleanSentences(p.text);
    for (const sentence of sentences) {
      const hasTerm = termRegex ? termRegex.test(sentence) : true;
      const inst = extractMeasurementInstrumentHeuristic(sentence);
      if (inst && !bestInstrument) {
        bestInstrument = inst;
      }
      if (!hasTerm) continue;

      if (!fallbackQuote) {
        fallbackQuote = sentence.slice(0, 500);
        fallbackPage = p.page;
      }

      let score = 1;
      if (defCueRegex.test(sentence)) score += 4;
      if (inst) score += 2;
      if (sentence.length >= 40 && sentence.length <= 360) score += 1;

      if (score > bestDefScore) {
        bestDefScore = score;
        bestDefSentence = sentence;
        bestDefPage = p.page;
        if (inst) bestInstrument = inst;
      }
    }
  }

  if (!bestInstrument) {
    for (const p of passages) {
      const inst = extractMeasurementInstrumentHeuristic(p.text);
      if (inst) {
        bestInstrument = inst;
        break;
      }
    }
  }

  const chosenQuote = (bestDefSentence || fallbackQuote || passages[0]?.text || '').slice(0, 600);
  let definitionText = '';
  if (bestDefSentence) {
    // Clean up definition prose while keeping exact meaning
    const explicitAsMatch = bestDefSentence.match(
      new RegExp(
        `(?:defined|conceptualized|operationalized|understood|framed)\\s+(?:${escapeRegExp(term)}[a-z]*\\s+)?as\\s+(.+)$`,
        'i',
      ),
    );
    if (explicitAsMatch && explicitAsMatch[1] && explicitAsMatch[1].length >= 16) {
      definitionText = explicitAsMatch[1].replace(/[.;\s]+$/, '').trim();
      definitionText = definitionText.charAt(0).toUpperCase() + definitionText.slice(1);
    } else if (defCueRegex.test(bestDefSentence)) {
      definitionText = bestDefSentence.slice(0, 420);
    } else if (bestInstrument) {
      definitionText = `Operationalized via ${bestInstrument}: ${bestDefSentence.slice(0, 280)}`;
    }
  }

  return {
    definitionText,
    measurementInstrument: bestInstrument,
    quote: chosenQuote,
    page: bestDefPage ?? fallbackPage,
  };
}

function isQuoteGroundedInPassages(quote: string, passages: ReadonlyArray<RetrievedTermPassage>): boolean {
  const normQuote = quote.toLowerCase().replace(/\s+/g, ' ').trim();
  if (normQuote.length < 12) return false;
  const probe = normQuote.slice(0, Math.min(48, normQuote.length));
  return passages.some((p) => p.text.toLowerCase().replace(/\s+/g, ' ').includes(probe));
}

// ── Deterministic + Cached Compatibility Classifier ─────────────────────────

const COMPAT_STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'over', 'after', 'under',
  'defined', 'definition', 'operationalized', 'conceptualized', 'measured', 'assessed',
  'construct', 'term', 'study', 'source', 'scale', 'measure', 'index', 'score', 'via',
  'using', 'through', 'refers', 'denotes', 'characterizes', 'ability', 'capacity',
]);

function extractContentTokens(text: string): Set<string> {
  const tokens = text
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !COMPAT_STOPWORDS.has(w));
  return new Set(tokens);
}

function jaccardSimilarity(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const token of a) {
    if (b.has(token)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  return union > 0 ? intersection / union : 0;
}

function normalizeInstrumentKey(instrument: string): string {
  const raw = instrument.trim().toLowerCase();
  if (!raw) return '';
  if (/\bcd[-\s]?risc\b|\bconnor[-\s]davidson\b/.test(raw)) return 'cd-risc';
  if (/\bbrs\b|\bbrief\s+resilience\s+scale\b/.test(raw)) return 'brs';
  if (/\bego[-\s]resilienc/.test(raw)) return 'ego-resiliency';
  if (/\bmbi\b|\bmaslach\s+burnout\b/.test(raw)) return 'mbi';
  if (/\bolbi\b|\boldenburg\s+burnout\b/.test(raw)) return 'olbi';
  if (/\bcbi\b|\bcopenhagen\s+burnout\b/.test(raw)) return 'cbi';
  if (/\bphq[-\s]?9\b/.test(raw)) return 'phq-9';
  if (/\bgad[-\s]?7\b/.test(raw)) return 'gad-7';
  if (/\bpss[-\s]?10\b|\bperceived\s+stress\b/.test(raw)) return 'pss';
  if (/\bpsqi\b|\bpittsburgh\s+sleep\b/.test(raw)) return 'psqi';
  if (/\bactigraph/.test(raw)) return 'actigraphy';
  if (/\bpolysomnograph|\bpsg\b/.test(raw)) return 'psg';
  if (/\bcortisol\b/.test(raw)) return 'cortisol';
  return raw.replace(/[^a-z0-9]+/g, '');
}

const POLARITY_PAIRS: ReadonlyArray<[RegExp, RegExp]> = [
  [/\b(?:stable\s+trait|personality\s+trait|dispositional|trait-like)\b/i, /\b(?:dynamic\s+process|state|outcome|recovery\s+trajectory|post-event\s+adaptation)\b/i],
  [/\b(?:subjective|self[-\s]?report|perceived|questionnaire)\b/i, /\b(?:objective|biomarker|physiological|actigraph|cortisol|polysomnograph|neural)\b/i],
  [/\b(?:clinical\s+diagnos|psychiatric\s+disorder|dsm|icd)\b/i, /\b(?:subclinical|everyday|general\s+population|non-clinical|well-being)\b/i],
  [/\b(?:organizational|systemic|community|infrastructure|ecological)\b/i, /\b(?:individual|personal|psychological|cognitive|emotional)\b/i],
  [/\b(?:absence\s+of\s+symptoms|symptom\s+resistance|no\s+psychopathology)\b/i, /\b(?:positive\s+growth|thriving|post-traumatic\s+growth|coping\s+skills)\b/i],
];

const NARROW_CUES = /\b(?:narrowly|specifically|solely|strictly|only|limited\s+to|single-item|brief|bounce[-\s]?back\s+only|subset|acute)\b/i;
const BROAD_CUES = /\b(?:broadly|umbrella|encompasses|multi-dimensional|multidimensional|overall|general|holistic|comprehensive|system-wide|including\s+both)\b/i;

export function classifyCompatibilityDeterministic(params: {
  canonicalDefinition: string;
  canonicalMeasure: string;
  lockedSourceDocId?: string | null;
  sourceDef: Pick<
    TermSourceDefinition,
    'docId' | 'definitionText' | 'measurementInstrument' | 'quote'
  >;
}): TermCompatibility {
  const { canonicalDefinition, canonicalMeasure, lockedSourceDocId, sourceDef } = params;

  if (lockedSourceDocId && sourceDef.docId === lockedSourceDocId) {
    return 'aligned';
  }

  const canonDef = canonicalDefinition.trim();
  const canonMeas = canonicalMeasure.trim();
  const srcDef = sourceDef.definitionText.trim();
  const srcMeas = sourceDef.measurementInstrument.trim();

  if (!canonDef && !canonMeas) {
    return srcDef || srcMeas ? 'unclear' : 'unclear';
  }
  if (!srcDef && !srcMeas) {
    return 'unclear';
  }

  const canonInstKey = normalizeInstrumentKey(canonMeas);
  const srcInstKey = normalizeInstrumentKey(srcMeas);

  const canonCombined = `${canonDef} ${canonMeas}`.trim();
  const srcCombined = `${srcDef} ${srcMeas}`.trim();

  // 1. Check ontological / operational polarity clash
  for (const [patA, patB] of POLARITY_PAIRS) {
    const canonA = patA.test(canonCombined);
    const canonB = patB.test(canonCombined);
    const srcA = patA.test(srcCombined);
    const srcB = patB.test(srcCombined);
    if ((canonA && !canonB && srcB && !srcA) || (canonB && !canonA && srcA && !srcB)) {
      return 'incompatible';
    }
  }

  // 2. Check measurement scale equivalence vs divergence
  const canonTokens = extractContentTokens(canonDef);
  const srcTokens = extractContentTokens(srcDef);
  const sim = jaccardSimilarity(canonTokens, srcTokens);

  if (canonInstKey && srcInstKey) {
    if (canonInstKey === srcInstKey) {
      if (sim >= 0.25 || !srcDef || !canonDef) return 'aligned';
    } else {
      // Different named psychometric scales/instruments
      // Known nested psychometric scales (BRS measures solely bounce-back subset of CD-RISC)
      if (canonInstKey === 'cd-risc' && srcInstKey === 'brs') {
        return 'narrower';
      }
      if (canonInstKey === 'brs' && srcInstKey === 'cd-risc') {
        return 'broader';
      }
      if (NARROW_CUES.test(srcCombined) && !NARROW_CUES.test(canonCombined)) {
        return 'narrower';
      }
      if (BROAD_CUES.test(srcCombined) && !BROAD_CUES.test(canonCombined)) {
        return 'broader';
      }
      return sim >= 0.35 ? 'narrower' : 'incompatible';
    }
  }

  // 3. Scope cues (narrower / broader)
  const srcNarrow = NARROW_CUES.test(srcDef) && !NARROW_CUES.test(canonDef);
  const srcBroad = BROAD_CUES.test(srcDef) && !BROAD_CUES.test(canonDef);
  if (srcNarrow && sim >= 0.14) return 'narrower';
  if (srcBroad && sim >= 0.14) return 'broader';

  // 4. Lexical overlap thresholds
  if (sim >= 0.42) return 'aligned';
  if (sim >= 0.18) {
    if (srcTokens.size > 0 && canonTokens.size > 0) {
      if (srcTokens.size < canonTokens.size * 0.72) return 'narrower';
      if (srcTokens.size > canonTokens.size * 1.38) return 'broader';
    }
    return 'narrower';
  }

  if (srcDef.length >= 24 && canonDef.length >= 24 && sim < 0.12) {
    return 'incompatible';
  }

  return 'unclear';
}

export interface ClassifyCompatibilityOptions {
  term: string;
  canonicalDefinition: string;
  canonicalMeasure?: string;
  lockedSourceDocId?: string | null;
  modelId?: string;
  session?: CouncilSession | null;
  offlineOnly?: boolean;
  bypassCache?: boolean;
  signal?: AbortSignal;
}

export interface ClassifyCompatibilityResult {
  compatibilities: Map<string, TermCompatibility>;
  cacheHits: number;
}

/**
 * Compares each source definition/measure against the canonical definition/measure.
 * Strictly cached in FeatureRuntime L1/L2 by `(canonicalHash, sourceDefHash, modelId)`.
 */
export async function classifyCompatibility(
  sourceDefs: ReadonlyArray<TermSourceDefinition>,
  options: ClassifyCompatibilityOptions,
  deps?: TermDriftEngineDependencies,
): Promise<ClassifyCompatibilityResult> {
  const runtime = deps?.runtime ?? featureRuntime;
  const compatibilities = new Map<string, TermCompatibility>();
  let cacheHits = 0;

  const canonicalDefinition = options.canonicalDefinition.trim();
  const canonicalMeasure = (options.canonicalMeasure ?? '').trim();
  if (sourceDefs.length === 0) {
    return { compatibilities, cacheHits };
  }

  const { modelId, canUseLlm } = resolveModelAndProviderReady(
    options.modelId,
    options.session ?? null,
    options.offlineOnly,
    deps,
  );

  const canonicalHash = computeStableHash([
    TERM_DRIFT_ENGINE_VERSION,
    options.term.trim().toLowerCase(),
    canonicalDefinition.toLowerCase(),
    canonicalMeasure.toLowerCase(),
  ]);

  const callLlm = deps?.callStructuredLlm ?? callStructuredJsonWithReliability;

  await mapWithConcurrency(
    sourceDefs,
    EXTRACTION_CONCURRENCY,
    options.signal,
    async (def) => {
      throwIfAborted(options.signal);

      // Locked canonical source is always aligned
      if (options.lockedSourceDocId && def.docId === options.lockedSourceDocId) {
        compatibilities.set(def.id, 'aligned');
        return;
      }

      // No canonical definition yet -> unclear until user locks one
      if (!canonicalDefinition && !canonicalMeasure) {
        compatibilities.set(def.id, 'unclear');
        return;
      }

      // Source has no explicit definition or measure -> unclear without LLM cost
      if (!def.definitionText.trim() && !def.measurementInstrument.trim()) {
        compatibilities.set(def.id, 'unclear');
        return;
      }

      const sourceDefHash = computeStableHash([
        def.definitionText.trim().toLowerCase(),
        def.measurementInstrument.trim().toLowerCase(),
      ]);
      const cacheKey = `term-compat:${canonicalHash}:${sourceDefHash}:${canUseLlm ? modelId : 'deterministic'}`;

      if (!options.bypassCache) {
        const cached = runtime.getCached<{ compatibility: TermCompatibility }>(cacheKey);
        if (
          cached.hit &&
          cached.value &&
          TermCompatibilitySchema.safeParse(cached.value.compatibility).success
        ) {
          cacheHits += 1;
          compatibilities.set(def.id, cached.value.compatibility);
          return;
        }
      }

      let classification: TermCompatibility;
      if (canUseLlm) {
        try {
          const llmRes = await callLlm({
            model: modelId,
            thinkingLevel: 'low',
            agentName: 'term-drift-classifier',
            stage: 'term_drift_classify',
            stageLabel: 'term_drift_classify',
            responseMimeType: 'application/json',
            schema: LlmCompatibilitySchema,
            signal: options.signal,
            timeoutMs: 25_000,
            systemInstruction:
              'You are a strict research methodologist auditing construct validity across scholarly sources. Compare a cited source construct definition & measurement scale against the author canonical definition. Return strictly JSON with {"compatibility": "aligned" | "narrower" | "broader" | "incompatible" | "unclear", "rationale": "..."}.',
            contents: JSON.stringify(
              {
                constructTerm: options.term,
                canonicalDefinition,
                canonicalMeasure,
                sourceCitation: def.citationLabel,
                sourceDefinition: def.definitionText,
                sourceMeasurementInstrument: def.measurementInstrument,
              },
              null,
              2,
            ),
          });
          classification = llmRes.data.compatibility;
        } catch (err) {
          if (isAbortError(err)) throw err;
          classification = classifyCompatibilityDeterministic({
            canonicalDefinition,
            canonicalMeasure,
            lockedSourceDocId: options.lockedSourceDocId,
            sourceDef: def,
          });
        }
      } else {
        classification = classifyCompatibilityDeterministic({
          canonicalDefinition,
          canonicalMeasure,
          lockedSourceDocId: options.lockedSourceDocId,
          sourceDef: def,
        });
      }

      runtime.setCached(
        cacheKey,
        { compatibility: classification },
        { feature: 'term_drift_compatibility', contentHash: `${canonicalHash}:${sourceDefHash}` },
      );
      compatibilities.set(def.id, classification);
    },
  );

  return { compatibilities, cacheHits };
}

// ── End-to-End Term Definition Extraction Pipeline ──────────────────────────

export interface ExtractTermDefinitionsParams {
  sessionId: string;
  session: CouncilSession | null;
  term: string;
  canonicalDefinition?: string;
  canonicalMeasure?: string;
  modelId?: string;
  offlineOnly?: boolean;
  bypassCache?: boolean;
  signal?: AbortSignal;
}

export interface ExtractTermDefinitionsResult {
  term: TrackedTermWithSources;
  warnings: TermDriftWarning[];
  retrievedPassageCount: number;
  cacheHit: boolean;
}

export async function extractTermDefinitions(
  params: ExtractTermDefinitionsParams,
  deps?: TermDriftEngineDependencies,
): Promise<ExtractTermDefinitionsResult> {
  throwIfAborted(params.signal);
  const runtime = deps?.runtime ?? featureRuntime;
  const cleanTerm = params.term.trim();
  if (cleanTerm.length < 2) {
    throw new Error('Construct term must be at least 2 characters.');
  }

  const existingTerm = findTrackedTermBySessionAndName(params.sessionId, cleanTerm);
  const { modelId, canUseLlm } = resolveModelAndProviderReady(
    params.modelId,
    params.session,
    params.offlineOnly,
    deps,
  );
  const callLlm = deps?.callStructuredLlm ?? callStructuredJsonWithReliability;

  // Step 1: Retrieve matching passages across session vault & evidence using BM25 + regex pre-filter
  const groupedSources = retrieveTermPassagesForSession({
    sessionId: params.sessionId,
    term: cleanTerm,
    session: params.session,
    deps,
  });

  let retrievedPassageCount = 0;
  for (const group of groupedSources.values()) {
    retrievedPassageCount += group.passages.length;
  }

  const sourceList = Array.from(groupedSources.values());
  let extractionCacheHits = 0;

  // Step 2: Extract explicit definition, measurement instrument & verbatim quote per source
  const extractedRows = await mapWithConcurrency(
    sourceList,
    EXTRACTION_CONCURRENCY,
    params.signal,
    async (group) => {
      throwIfAborted(params.signal);
      const passagesHash = computeStableHash([
        TERM_DRIFT_ENGINE_VERSION,
        cleanTerm.toLowerCase(),
        group.docId,
        group.passages.map((p) => `${p.page ?? 0}:${p.text}`),
      ]);
      const extractKey = `term-extract:${passagesHash}:${canUseLlm ? modelId : 'deterministic'}`;

      if (!params.bypassCache) {
        const cached = runtime.getCached<{
          definitionText: string;
          measurementInstrument: string;
          quote: string;
          page: number | null;
        }>(extractKey);
        if (cached.hit && cached.value) {
          extractionCacheHits += 1;
          return {
            docId: group.docId,
            citationLabel: group.citationLabel,
            ...cached.value,
          };
        }
      }

      const deterministic = extractSourceDefinitionDeterministic(cleanTerm, group.passages);
      let extracted = deterministic;

      if (canUseLlm) {
        try {
          const llmRes = await callLlm({
            model: modelId,
            thinkingLevel: 'low',
            agentName: 'term-drift-extractor',
            stage: 'term_drift_extract',
            stageLabel: 'term_drift_extract',
            responseMimeType: 'application/json',
            schema: LlmTermDefinitionSchema,
            signal: params.signal,
            timeoutMs: 25_000,
            systemInstruction:
              'You extract how a specific academic source defines and operationalizes a construct term. Only extract what is explicitly supported in the provided passages. Copy a short verbatim quote directly from the passages without altering words. Return JSON with { definitionText, measurementInstrument, quote, page }.',
            contents: JSON.stringify(
              {
                constructTerm: cleanTerm,
                sourceCitation: group.citationLabel,
                passages: group.passages.map((p) => ({
                  page: p.page,
                  text: p.text,
                })),
              },
              null,
              2,
            ),
          });

          const groundedQuote = isQuoteGroundedInPassages(llmRes.data.quote, group.passages)
            ? llmRes.data.quote
            : deterministic.quote;

          extracted = {
            definitionText: llmRes.data.definitionText || deterministic.definitionText,
            measurementInstrument:
              llmRes.data.measurementInstrument || deterministic.measurementInstrument,
            quote: groundedQuote,
            page: llmRes.data.page ?? deterministic.page,
          };
        } catch (err) {
          if (isAbortError(err)) throw err;
          extracted = deterministic;
        }
      }

      runtime.setCached(extractKey, extracted, {
        feature: 'term_drift_extraction',
        contentHash: passagesHash,
      });

      return {
        docId: group.docId,
        citationLabel: group.citationLabel,
        ...extracted,
      };
    },
  );

  // Step 3: Upsert tracked term (preserving existing canonical definition if user already locked one)
  const resolvedCanonicalDef =
    params.canonicalDefinition !== undefined
      ? params.canonicalDefinition.trim()
      : existingTerm?.canonicalDefinition ?? '';
  const resolvedCanonicalMeasure =
    params.canonicalMeasure !== undefined
      ? params.canonicalMeasure.trim()
      : existingTerm?.canonicalMeasure ?? '';

  const trackedTerm = upsertTrackedTerm({
    id: existingTerm?.id,
    sessionId: params.sessionId,
    term: cleanTerm,
    canonicalDefinition: resolvedCanonicalDef,
    canonicalMeasure: resolvedCanonicalMeasure,
    lockedSourceDocId: existingTerm?.lockedSourceDocId ?? null,
  });

  // Build draft source definition objects
  const preliminaryDefs: TermSourceDefinition[] = extractedRows.map((row) => ({
    id: createTermSourceDefId(trackedTerm.id, row.docId),
    termId: trackedTerm.id,
    docId: row.docId,
    citationLabel: row.citationLabel,
    definitionText: row.definitionText,
    measurementInstrument: row.measurementInstrument,
    compatibility: 'unclear',
    quote: row.quote,
    page: row.page,
  }));

  // Step 4: Classify compatibility against canonical definition if present
  const { compatibilities } = await classifyCompatibility(
    preliminaryDefs,
    {
      term: trackedTerm.term,
      canonicalDefinition: trackedTerm.canonicalDefinition,
      canonicalMeasure: trackedTerm.canonicalMeasure,
      lockedSourceDocId: trackedTerm.lockedSourceDocId,
      modelId: params.modelId,
      session: params.session,
      offlineOnly: params.offlineOnly,
      bypassCache: params.bypassCache,
      signal: params.signal,
    },
    deps,
  );

  const classifiedDefs = preliminaryDefs.map((def) => ({
    ...def,
    compatibility: compatibilities.get(def.id) ?? def.compatibility,
  }));

  const savedDefs = replaceTermSourceDefinitions(trackedTerm.id, classifiedDefs);
  const termWithSources: TrackedTermWithSources = {
    ...trackedTerm,
    sourceDefinitions: savedDefs,
  };

  // Step 5: Run zero-LLM deterministic drift scan across all session tracked terms
  const allSessionTerms = listTrackedTermsBySession(params.sessionId);
  const warnings = scanSessionDraftForDrift(
    params.session?.report.markdown ?? '',
    allSessionTerms,
    { evidence: params.session?.evidence },
  );

  return {
    term: termWithSources,
    warnings,
    retrievedPassageCount,
    cacheHit: sourceList.length > 0 && extractionCacheHits === sourceList.length,
  };
}

export async function updateCanonicalDefinitionAndReclassify(
  params: {
    termId: string;
    canonicalDefinition: string;
    canonicalMeasure: string;
    lockedSourceDocId: string | null;
    session: CouncilSession | null;
    modelId?: string;
    offlineOnly?: boolean;
    bypassCache?: boolean;
    signal?: AbortSignal;
  },
  deps?: TermDriftEngineDependencies,
): Promise<{
  term: TrackedTermWithSources;
  warnings: TermDriftWarning[];
  reclassifiedCount: number;
  cacheHits: number;
} | null> {
  const existing = getTrackedTermById(params.termId);
  if (!existing) return null;

  const { compatibilities, cacheHits } = await classifyCompatibility(
    existing.sourceDefinitions,
    {
      term: existing.term,
      canonicalDefinition: params.canonicalDefinition,
      canonicalMeasure: params.canonicalMeasure,
      lockedSourceDocId: params.lockedSourceDocId,
      modelId: params.modelId,
      session: params.session,
      offlineOnly: params.offlineOnly,
      bypassCache: params.bypassCache,
      signal: params.signal,
    },
    deps,
  );

  const updated = updateTrackedTermCanonical({
    termId: existing.id,
    canonicalDefinition: params.canonicalDefinition,
    canonicalMeasure: params.canonicalMeasure,
    lockedSourceDocId: params.lockedSourceDocId,
    compatibilities,
  });

  if (!updated) return null;

  const allSessionTerms = listTrackedTermsBySession(updated.sessionId);
  const warnings = scanSessionDraftForDrift(
    params.session?.report.markdown ?? '',
    allSessionTerms,
    { evidence: params.session?.evidence },
  );

  return {
    term: updated,
    warnings,
    reclassifiedCount: updated.sourceDefinitions.length,
    cacheHits,
  };
}

export function scanSessionDraftForDrift(
  draftMarkdown: string,
  sessionTerms: ReadonlyArray<TrackedTermWithSources>,
  options: ScanDraftForTermDriftOptions & { termIds?: ReadonlyArray<string> } = {},
): TermDriftWarning[] {
  const filterSet =
    options.termIds && options.termIds.length > 0 ? new Set(options.termIds) : null;
  const filteredTerms = filterSet
    ? sessionTerms.filter((t) => filterSet.has(t.id))
    : sessionTerms;

  const trackedTerms: TrackedTerm[] = filteredTerms.map(
    ({ sourceDefinitions: _omit, ...term }) => term,
  );
  const sourceDefs: TermSourceDefinition[] = filteredTerms.flatMap((t) => t.sourceDefinitions);

  return scanDraftForTermDrift(draftMarkdown, trackedTerms, sourceDefs, options);
}

export function timedScanSessionDraftForDrift(
  draftMarkdown: string,
  sessionTerms: ReadonlyArray<TrackedTermWithSources>,
  options: ScanDraftForTermDriftOptions & { termIds?: ReadonlyArray<string> } = {},
): { warnings: TermDriftWarning[]; scanDurationMs: number } {
  const start = performance.now();
  const warnings = scanSessionDraftForDrift(draftMarkdown, sessionTerms, options);
  const scanDurationMs = Math.round((performance.now() - start) * 100) / 100;
  return { warnings, scanDurationMs };
}
