import express, { Router, type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import {
  CSL_STYLES,
  formatBibliography,
  formatCitationGroup,
  normalizeCslStyle,
  type FormattedBibliographyItem,
} from '../../src/council/cslFormatter';
import type { CouncilSession, CslStyleId, EvidenceRecord } from '../../src/council/types';
import { getCouncilSession } from '../councilEngine';
import { classifyEpistemicTier } from '../epistemicEngine';
import {
  getLibraryDocumentDetail,
  listLibraryDocuments,
  type LibraryDocumentDetailFull,
  type LibraryDocumentFull,
  type ListLibraryDocumentsFilter,
} from '../libraryDb';
import {
  runStatisticalForensics,
  type StatisticalForensicsReport,
} from '../statisticalForensics';
import { extractClaimsFromMarkdown } from '../verification/claimExtractor';
import { runHybridClaimVerification } from '../verification/hybridVerifier';
import { createLibraryChunkLoader } from '../verification/passageRetriever';
import type { ExtractedClaim, GranularCitationCheck } from '../verification/types';
import {
  WordAddinAuditDocumentRequestSchema,
  type DraftAuditDetail,
} from '../../src/council/draftAuditTypes';
import {
  prepareDraftAudit,
  runOrResumeDraftAudit,
  type DraftAuditEngineDeps,
} from '../engine/draftAuditEngine';

export interface WordAddinLibraryItem {
  id: string;
  title: string;
  authors: string[];
  year?: number;
  venue?: string;
  doi?: string;
  arxivId?: string;
  pmid?: string;
  url: string;
  source: 'library' | 'session';
  snippet: string;
  evidence: EvidenceRecord;
}

export interface WordAddinCiteRequest {
  itemIds: string[];
  allCitedIds?: string[];
  style?: CslStyleId;
  councilId?: string;
}

export interface WordAddinCiteResponse {
  ok: true;
  style: CslStyleId;
  heading: string;
  inlineCitation: string;
  inlineByItemId: Record<string, string>;
  referenceNumbers: Record<string, number>;
  bibliography: FormattedBibliographyItem[];
  missingIds: string[];
}

export interface WordAddinVerifySelectionRequest {
  text: string;
  citedIds?: string[];
  councilId?: string;
  alpha?: number;
}

export interface WordAddinVerifySummary {
  supported: number;
  partiallySupported: number;
  contradicted: number;
  unsupported: number;
  uncited: number;
  retracted: number;
  forensicsErrors: number;
  forensicsWarnings: number;
}

export interface WordAddinVerifySelectionResponse {
  ok: true;
  checkedAt: string;
  claimCount: number;
  summary: WordAddinVerifySummary;
  checks: GranularCitationCheck[];
  forensics: StatisticalForensicsReport;
}

export interface WordAddinAuditDocumentResponse extends DraftAuditDetail {
  ok: true;
}

export interface WordAddinRouterDeps {
  listDocuments?: (filter?: ListLibraryDocumentsFilter) => LibraryDocumentFull[];
  getDocumentDetail?: (docId: string) => LibraryDocumentDetailFull | null;
  getSession?: (councilId: string) => CouncilSession | null | undefined;
  verifyClaims?: typeof runHybridClaimVerification;
  runForensics?: typeof runStatisticalForensics;
  draftAuditDeps?: DraftAuditEngineDeps;
  staticDir?: string;
}

const citeBodySchema = z.object({
  itemIds: z.array(z.string().trim().min(1)).min(1),
  allCitedIds: z.array(z.string().trim().min(1)).optional(),
  style: z.string().trim().optional(),
  councilId: z.string().trim().optional(),
});

const MAX_WORD_VERIFY_CITED_IDS = 50;
const MAX_WORD_VERIFY_CLAIMS = 120;

const verifySelectionBodySchema = z.object({
  text: z.string().trim().min(1).max(60_000),
  citedIds: z.array(z.string().trim().min(1)).max(MAX_WORD_VERIFY_CITED_IDS).optional(),
  councilId: z.string().trim().optional(),
  alpha: z.number().positive().max(0.5).optional(),
});

function isAllowedLoopbackOrigin(origin: string | undefined): boolean {
  if (!origin) return false;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '[::1]';
  } catch {
    return false;
  }
}

export function libraryDocToEvidenceRecord(
  doc: LibraryDocumentFull | LibraryDocumentDetailFull,
): EvidenceRecord {
  const detail = doc as Partial<LibraryDocumentDetailFull>;
  const chunkText = Array.isArray(detail.chunks)
    ? detail.chunks
        .slice(0, 6)
        .map((c) => c.text)
        .join('\n')
    : '';
  const rawSnippet =
    doc.executiveSummary?.trim() ||
    doc.keyPoints.slice(0, 3).join(' ') ||
    chunkText.slice(0, 1200) ||
    doc.title;
  const fallbackUrl = doc.doi
    ? `https://doi.org/${encodeURIComponent(doc.doi.trim())}`
    : doc.arxivId
      ? `https://arxiv.org/abs/${encodeURIComponent(doc.arxivId.trim())}`
      : `http://127.0.0.1:3000/api/library/documents/${encodeURIComponent(doc.id)}`;
  const rawSourceUrl = doc.sourceUrl?.trim() ?? '';
  const safeSourceUrl =
    /^https?:\/\//i.test(rawSourceUrl) ? rawSourceUrl : '';

  return {
    id: doc.id,
    provider: 'vault_rag',
    query: '',
    url: safeSourceUrl || fallbackUrl,
    title: doc.title,
    rawSnippet,
    fullTextExcerpt: chunkText ? chunkText.slice(0, 4000) : rawSnippet,
    extractedFacts: doc.keyPoints ?? [],
    retrievedBy: 'word-addin',
    retrievedAt: doc.updatedAt || doc.createdAt || new Date().toISOString(),
    vaultDocId: doc.id,
    doi: doc.doi,
    authors: doc.authors,
    venue: doc.venue,
    publicationYear: doc.year,
    arxivId: doc.arxivId,
    pmid: doc.pmid,
  };
}

function dedupeIds(ids: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of ids) {
    const clean = id.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

function resolveEvidenceRecords(
  requestedIds: string[],
  councilId: string | undefined,
  deps: Required<Pick<WordAddinRouterDeps, 'listDocuments' | 'getDocumentDetail' | 'getSession'>>,
): { byId: Map<string, EvidenceRecord>; missingIds: string[] } {
  const byId = new Map<string, EvidenceRecord>();
  const missingIds: string[] = [];
  const session = councilId ? deps.getSession(councilId) : undefined;
  const sessionById = new Map<string, EvidenceRecord>();

  if (session?.evidence) {
    for (const ev of session.evidence) {
      sessionById.set(ev.id, ev);
    }
  }

  let cachedDocs: Map<string, LibraryDocumentFull> | null = null;
  const getFallbackDoc = (id: string): LibraryDocumentFull | undefined => {
    if (!cachedDocs) {
      cachedDocs = new Map(deps.listDocuments({}).map((doc) => [doc.id, doc]));
    }
    return cachedDocs.get(id);
  };

  for (const id of requestedIds) {
    const fromSession = sessionById.get(id);
    if (fromSession) {
      byId.set(id, fromSession);
      continue;
    }
    const detail = deps.getDocumentDetail(id);
    if (detail) {
      byId.set(id, libraryDocToEvidenceRecord(detail));
      continue;
    }
    const summary = getFallbackDoc(id);
    if (summary) {
      byId.set(id, libraryDocToEvidenceRecord(summary));
      continue;
    }
    missingIds.push(id);
  }

  return { byId, missingIds };
}

function summarizeVerificationChecks(
  checks: GranularCitationCheck[],
  forensics: StatisticalForensicsReport,
): WordAddinVerifySummary {
  let supported = 0;
  let partiallySupported = 0;
  let contradicted = 0;
  let unsupported = 0;
  let uncited = 0;
  let retracted = 0;

  for (const check of checks) {
    switch (check.granularVerdict) {
      case 'supported':
        supported += 1;
        break;
      case 'numeric_mismatch':
      case 'scope_overclaim':
      case 'unaudited':
        partiallySupported += 1;
        break;
      case 'contradicted':
        contradicted += 1;
        break;
      case 'unsupported':
        unsupported += 1;
        break;
      case 'uncited_claim':
        uncited += 1;
        break;
      case 'retracted':
        retracted += 1;
        break;
    }
  }

  return {
    supported,
    partiallySupported,
    contradicted,
    unsupported,
    uncited,
    retracted,
    forensicsErrors: forensics.summary.errorCount,
    forensicsWarnings: forensics.summary.warningCount,
  };
}

export function createWordAddinRouter(deps: WordAddinRouterDeps = {}): Router {
  const router = Router();
  const resolvedDeps = {
    listDocuments: deps.listDocuments ?? listLibraryDocuments,
    getDocumentDetail: deps.getDocumentDetail ?? getLibraryDocumentDetail,
    getSession: deps.getSession ?? getCouncilSession,
    verifyClaims: deps.verifyClaims ?? runHybridClaimVerification,
    runForensics: deps.runForensics ?? runStatisticalForensics,
    staticDir: deps.staticDir ?? path.resolve(process.cwd(), 'extensions', 'word-addin'),
  };

  router.use('/api/word-addin', (req: Request, res: Response, next) => {
    const origin = req.headers.origin;
    if (isAllowedLoopbackOrigin(origin) && origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Council-Token');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  router.get('/api/word-addin/search', (req: Request, res: Response) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      const councilId =
        typeof req.query.councilId === 'string' && req.query.councilId.trim()
          ? req.query.councilId.trim()
          : undefined;
      const rawLimit = Number(req.query.limit ?? 25);
      const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(1, Math.floor(rawLimit)), 100) : 25;

      const items: WordAddinLibraryItem[] = [];
      const seenKeys = new Set<string>();

      const pushItem = (item: WordAddinLibraryItem) => {
        const dedupeKey = item.doi
          ? `doi:${item.doi.trim().toLowerCase()}`
          : `id:${item.id.trim().toLowerCase()}`;
        if (seenKeys.has(dedupeKey)) return;
        seenKeys.add(dedupeKey);
        items.push(item);
      };

      const docs = resolvedDeps.listDocuments({ q: q || undefined, councilId });
      for (const doc of docs) {
        const ev = libraryDocToEvidenceRecord(doc);
        pushItem({
          id: doc.id,
          title: doc.title,
          authors: doc.authors,
          year: doc.year,
          venue: doc.venue,
          doi: doc.doi,
          arxivId: doc.arxivId,
          pmid: doc.pmid,
          url: ev.url,
          source: 'library',
          snippet: ev.rawSnippet.slice(0, 280),
          evidence: ev,
        });
      }

      if (councilId) {
        const session = resolvedDeps.getSession(councilId);
        if (session?.evidence) {
          const needle = q.toLowerCase();
          for (const ev of session.evidence) {
            if (ev.isRetracted) continue;
            if (needle) {
              const hay = [
                ev.title,
                ...(ev.authors ?? []),
                ev.venue ?? '',
                ev.doi ?? '',
                ev.rawSnippet ?? '',
              ]
                .join(' ')
                .toLowerCase();
              if (!hay.includes(needle)) continue;
            }
            pushItem({
              id: ev.id,
              title: ev.title,
              authors: ev.authors ?? [],
              year: ev.publicationYear,
              venue: ev.venue,
              doi: ev.doi,
              arxivId: ev.arxivId,
              pmid: ev.pmid,
              url: ev.url,
              source: 'session',
              snippet: ev.rawSnippet.slice(0, 280),
              evidence: ev,
            });
          }
        }
      }

      res.json({
        ok: true,
        query: q,
        total: items.length,
        styles: CSL_STYLES,
        items: items.slice(0, limit),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Word Add-in library search failed.',
      });
    }
  });

  router.post('/api/word-addin/cite', (req: Request, res: Response) => {
    const parsed = citeBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid citation request payload.',
        details: parsed.error.flatten(),
      });
      return;
    }

    try {
      const style = normalizeCslStyle(parsed.data.style, 'apa');
      const requestedItemIds = dedupeIds(parsed.data.itemIds);
      const orderedAllIds = dedupeIds([
        ...(parsed.data.allCitedIds ?? []),
        ...requestedItemIds,
      ]);

      const { byId, missingIds } = resolveEvidenceRecords(
        orderedAllIds,
        parsed.data.councilId,
        resolvedDeps,
      );

      const resolvedOrderedIds = orderedAllIds.filter((id) => byId.has(id));
      const resolvedEvidence = resolvedOrderedIds
        .map((id) => byId.get(id))
        .filter((ev): ev is EvidenceRecord => Boolean(ev));

      if (resolvedEvidence.length === 0) {
        res.status(404).json({
          error: 'No matching library or session sources found for requested itemIds.',
          missingIds,
        });
        return;
      }

      const referenceNumbers: Record<string, number> = {};
      resolvedOrderedIds.forEach((id, idx) => {
        referenceNumbers[id] = idx + 1;
      });

      const currentGroup = requestedItemIds
        .filter((id) => byId.has(id))
        .map((id) => ({
          ev: byId.get(id)!,
          refNum: referenceNumbers[id],
        }));

      const inlineCitation = formatCitationGroup(currentGroup, style);
      const inlineByItemId: Record<string, string> = {};
      for (const id of resolvedOrderedIds) {
        inlineByItemId[id] = formatCitationGroup(
          [{ ev: byId.get(id)!, refNum: referenceNumbers[id] }],
          style,
        );
      }

      const bibliography = formatBibliography(resolvedEvidence, style, resolvedOrderedIds);

      const response: WordAddinCiteResponse = {
        ok: true,
        style,
        heading: style === 'mla' ? 'Works Cited' : 'References',
        inlineCitation,
        inlineByItemId,
        referenceNumbers,
        bibliography,
        missingIds,
      };

      res.json(response);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Word Add-in citation formatting failed.',
      });
    }
  });

  router.post('/api/word-addin/verify-selection', async (req: Request, res: Response) => {
    const parsed = verifySelectionBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid selection verification payload.',
        details: parsed.error.flatten(),
      });
      return;
    }

    try {
      const checkedAt = new Date().toISOString();
      const selectionText = parsed.data.text;
      const citedIds = dedupeIds(parsed.data.citedIds ?? []);
      const evidenceById = new Map<string, EvidenceRecord>();

      if (parsed.data.councilId) {
        const session = resolvedDeps.getSession(parsed.data.councilId);
        if (session?.evidence) {
          for (const ev of session.evidence) {
            evidenceById.set(ev.id.toLowerCase(), ev);
          }
        }
      }

      if (citedIds.length > 0) {
        const { byId } = resolveEvidenceRecords(citedIds, parsed.data.councilId, resolvedDeps);
        for (const [id, ev] of byId.entries()) {
          evidenceById.set(id.toLowerCase(), ev);
        }
      }

      let claims: ExtractedClaim[] = extractClaimsFromMarkdown(selectionText, {
        includeUncited: true,
      }).slice(0, 40);

      if (citedIds.length > 0 && claims.length > 0) {
        const uniqueCitedIds = Array.from(new Set(citedIds));
        const mapped: ExtractedClaim[] = [];
        let counter = 0;
        for (const claim of claims) {
          if (mapped.length >= MAX_WORD_VERIFY_CLAIMS) break;
          if (claim.cited && claim.evidenceId) {
            mapped.push(claim);
          } else {
            for (const citedId of uniqueCitedIds) {
              if (mapped.length >= MAX_WORD_VERIFY_CLAIMS) break;
              counter += 1;
              mapped.push({
                ...claim,
                claimId: `word-claim-${counter}`,
                cited: true,
                evidenceId: citedId,
              });
            }
          }
        }
        claims = mapped;
      }

      const forensics = resolvedDeps.runForensics({
        markdown: selectionText,
        alpha: parsed.data.alpha,
      });

      const nliResult = await resolvedDeps.verifyClaims({
        claims,
        evidenceById,
        model: 'local-word-addin-nli',
        auditorName: 'Council Word Add-in Auditor',
        checkedAt,
        enableLocalFastPath: true,
        classifyTier: (ev) => classifyEpistemicTier(ev).tier,
        chunkLoader: createLibraryChunkLoader(),
        callModel: async () => ({
          text: JSON.stringify({ checks: [] }),
          usedModel: 'local-word-addin-nli',
          durationMs: 0,
        }),
      });

      const summary = summarizeVerificationChecks(nliResult.checks, forensics);
      const response: WordAddinVerifySelectionResponse = {
        ok: true,
        checkedAt,
        claimCount: claims.length,
        summary,
        checks: nliResult.checks,
        forensics,
      };

      res.json(response);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Word Add-in selection verification failed.',
      });
    }
  });

  // POST /api/word-addin/audit-document — full-manuscript citation audit for Microsoft Word Add-in
  router.post('/api/word-addin/audit-document', async (req: Request, res: Response) => {
    const parsed = WordAddinAuditDocumentRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid whole-document audit payload.',
        details: parsed.error.flatten(),
      });
      return;
    }

    const abortController = new AbortController();
    const handleDisconnect = () => {
      if (!res.writableEnded && !abortController.signal.aborted) {
        abortController.abort(new Error('Word Add-in client disconnected during audit.'));
      }
    };
    req.on('aborted', handleDisconnect);
    res.on('close', handleDisconnect);

    try {
      const sessionId = parsed.data.councilId || 'word-addin-session';
      const filename = parsed.data.filename || 'word-document.docx';
      const prepared = await prepareDraftAudit({
        sessionId,
        filename,
        text: parsed.data.text,
      });

      const mergedDeps: DraftAuditEngineDeps = {
        getSession: resolvedDeps.getSession,
        listLibraryDocs: (cid) => resolvedDeps.listDocuments(cid ? { councilId: cid } : {}),
        getLibraryDocDetail: resolvedDeps.getDocumentDetail,
        ...deps.draftAuditDeps,
      };

      const detail = await runOrResumeDraftAudit(prepared.audit.id, {
        signal: abortController.signal,
        offlineOnly: parsed.data.offlineOnly ?? false,
        deps: mergedDeps,
      });

      if (res.writableEnded || res.destroyed) return;
      const response: WordAddinAuditDocumentResponse = {
        ok: true,
        ...detail,
      };
      res.json(response);
    } catch (err) {
      if (res.writableEnded || res.destroyed) return;
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Word Add-in whole-document audit failed.',
      });
    } finally {
      req.off('aborted', handleDisconnect);
      res.off('close', handleDisconnect);
    }
  });

  if (fs.existsSync(resolvedDeps.staticDir)) {
    router.use(
      '/word-addin',
      express.static(resolvedDeps.staticDir, {
        setHeaders: (res) => {
          res.setHeader('X-Content-Type-Options', 'nosniff');
        },
      }),
    );
  }

  return router;
}
