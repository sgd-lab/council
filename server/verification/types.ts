import type { CitationCheck, CitationVerdict, EvidenceRecord } from '../../src/council/types';
import type { VaultExtractedTable } from '../../src/council/ragCore';
import type { ContextPackingTelemetry } from '../engine/contextPacker';

export type GranularVerdict =
  | 'supported'
  | 'numeric_mismatch'
  | 'scope_overclaim'
  | 'contradicted'
  | 'unsupported'
  | 'retracted'
  | 'uncited_claim'
  | 'unaudited';

export type VerificationPath =
  | 'deterministic_retraction'
  | 'deterministic_uncited'
  | 'deterministic_missing'
  | 'deterministic_blocked'
  | 'local_fast_path'
  | 'llm_frontier';

export interface ExtractedClaim {
  claimId: string;
  sectionSlug: string;
  sectionTitle: string;
  claimText: string;
  evidenceId: string;
  cited: boolean;
  isFactualAssertion: boolean;
  factualSignals: string[];
  charOffset: number;
}

export interface RetrievedChunk {
  id: string;
  pageNumber: number;
  sectionHeading: string;
  text: string;
  charStart: number;
  charEnd: number;
  score: number;
  isTableChunk?: boolean;
  embedding?: number[];
  rrfScore?: number;
  mmrScore?: number;
  enrichedText?: string;
}

export interface RetrievedTable {
  id: string;
  title: string;
  pageNumber: number;
  headers: string[];
  rows: string[][];
  linearizedText: string;
  score: number;
}

export interface LoadedDocumentSource {
  docId: string;
  title: string;
  chunks: Array<{
    id: string;
    pageNumber: number;
    sectionHeading: string;
    text: string;
    charStart: number;
    charEnd: number;
    isTableChunk?: boolean;
    embedding?: number[];
  }>;
  tables: VaultExtractedTable[];
  fullText?: string;
}

export type EvidenceChunkLoader = (
  evidence: EvidenceRecord,
) => LoadedDocumentSource | null | Promise<LoadedDocumentSource | null>;

export interface RetrievedEvidenceContext {
  evidenceId: string;
  title: string;
  chunks: RetrievedChunk[];
  tables: RetrievedTable[];
  extractedFacts: string[];
  formattedContext: string;
  totalChars: number;
  packingTelemetry?: ContextPackingTelemetry;
}

export interface LocalVerificationAssessment {
  resolved: boolean;
  granularVerdict?: GranularVerdict;
  confidence: number;
  rationale: string;
  matchedChunkIds: string[];
  matchedTableIds: string[];
}

export interface GranularCitationCheck extends CitationCheck {
  granularVerdict: GranularVerdict;
  verificationPath: VerificationPath;
  confidence?: number;
  matchedChunkIds?: string[];
  matchedTableIds?: string[];
  evidenceCharCount?: number;
  claimId?: string;
  sentenceHash?: string;
  producingModel?: string;
  auditorModel?: string;
  contradictingEvidenceIds?: string[];
}

export interface RetractionWatchEntry {
  recordId?: string;
  doi?: string;
  retractionDoi?: string;
  pmid?: string;
  retractionPmid?: string;
  title?: string;
  reason?: string;
  retractionDate?: string;
  retractionNature?: string;
}

export interface PubMedRetractionCheckResult {
  pmid: string;
  checked: boolean;
  isRetracted: boolean;
  hasErratum: boolean;
  publicationTypes: string[];
  note?: string;
}

export function mapGranularToLegacyVerdict(verdict: GranularVerdict): CitationVerdict {
  switch (verdict) {
    case 'supported':
      return 'verified';
    case 'scope_overclaim':
      return 'partially_supported';
    case 'numeric_mismatch':
    case 'contradicted':
    case 'retracted':
      return 'contradicted';
    case 'unsupported':
    case 'uncited_claim':
      return 'unsupported';
    case 'unaudited':
      return 'unaudited';
  }
}

export function normalizeGranularVerdict(raw?: string): GranularVerdict {
  const v = String(raw || '')
    .trim()
    .toLowerCase();
  if (v === 'supported' || v === 'verified') return 'supported';
  if (v === 'numeric_mismatch' || v === 'number_mismatch' || v === 'numerical_mismatch') {
    return 'numeric_mismatch';
  }
  if (v === 'scope_overclaim' || v === 'partially_supported' || v === 'partial' || v === 'overclaim') {
    return 'scope_overclaim';
  }
  if (v === 'contradicted' || v === 'refuted') return 'contradicted';
  if (v === 'retracted') return 'retracted';
  if (v === 'uncited_claim' || v === 'uncited') return 'uncited_claim';
  if (v === 'unsupported') return 'unsupported';
  return 'unaudited';
}
