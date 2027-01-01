import { Router, type Request, type Response } from 'express';
import { getCouncilSession } from '../councilEngine';
import {
  hasCouncilSessionInDb,
  listReportComments,
  loadCouncilSessionFromDb,
} from '../chatsDb';
import { buildSentenceProvenance } from '../engine/claimProvenance';
import { exportReportToDocxBuffer } from '../docxExporter';
import {
  exportEvidenceToRIS,
  formatInlineCitationsInMarkdown,
  formatReportMarkdownWithCsl,
  normalizeCslStyle,
  serializeEvidenceToCslJson,
} from '../../src/council/cslFormatter';
import { stripManuscriptReferences } from '../../src/council/referenceVisibility';
import {
  buildAuditManifest,
  exportAuditProofBundleHtml,
  exportEvidenceToBibTeX,
  exportReportToLaTeX,
  exportReportToTypst,
  exportShareableReportHtml,
} from '../../src/council/scholarlyExport';
import type { CouncilSession } from '../../src/council/types';
import { runStatisticalForensics } from '../statisticalForensics';
import {
  buildCouncilPack,
  type CouncilPackDiscoveryQuery,
  type CouncilPackModelLedgerEntry,
  type CouncilPackSourceDigest,
} from '../councilPack';
import {
  formatProtocolSummaryMarkdown,
  resolveLatestProtocolSafe,
  toProtocolManifestEntry,
} from '../engine/researchProtocol';
import { hydrateCustomCslStylesIntoFormatter } from '../customCslStore';
import { resolveScholarlyCrossRefsInMarkdown } from '../../src/council/scholarlyNodes';

function withResolvedCrossRefs(session: CouncilSession, markdownOverride?: string): CouncilSession {
  const rawMarkdown = typeof markdownOverride === 'string' ? markdownOverride : session.report?.markdown || '';
  const resolved = resolveScholarlyCrossRefsInMarkdown(rawMarkdown);
  if (resolved === session.report?.markdown) return session;
  return {
    ...session,
    report: {
      ...session.report,
      markdown: resolved,
    },
  };
}

function safeFileSlug(raw: string): string {
  return (
    raw
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'council-report'
  );
}

function parseIncludeReferencesParam(value: unknown, defaultValue = true): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (normalized === 'false' || normalized === '0' || normalized === 'no' || normalized === 'off') {
      return false;
    }
    if (normalized === 'true' || normalized === '1' || normalized === 'yes' || normalized === 'on') {
      return true;
    }
  }
  return defaultValue;
}

function resolveExportSession(id: string): CouncilSession | null {
  const cleanId = id.trim();
  if (!cleanId) return null;
  const mem = getCouncilSession(cleanId);
  if (mem) return mem;
  if (hasCouncilSessionInDb(cleanId)) {
    return loadCouncilSessionFromDb(cleanId);
  }
  return null;
}

export function createExportRouter(): Router {
  const router = Router();

  const handleDocxExport = async (req: Request, res: Response) => {
    try {
      const session = resolveExportSession(req.params.id);
      if (!session) {
        res.status(404).json({ error: 'Council session not found' });
        return;
      }
      const body = (req.body ?? {}) as {
        style?: unknown;
        includeReferences?: unknown;
        markdown?: unknown;
      };
      hydrateCustomCslStylesIntoFormatter();
      const style = normalizeCslStyle(body.style ?? req.query.style, 'apa');
      const includeReferences = parseIncludeReferencesParam(
        body.includeReferences ?? req.query.includeReferences,
        true,
      );
      const exportSession = withResolvedCrossRefs(
        session,
        typeof body.markdown === 'string' ? body.markdown : undefined,
      );
      const protocolRecord = resolveLatestProtocolSafe(session.id);
      const protocolEntry = protocolRecord ? toProtocolManifestEntry(protocolRecord) : null;
      const buffer = await exportReportToDocxBuffer(exportSession, style, {
        includeReferences,
        protocol: protocolEntry,
      });
      const slug = safeFileSlug(session.report?.title || session.title || session.id);
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      );
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Disposition', `attachment; filename="${slug}-${safeFileSlug(style)}.docx"`);
      res.send(buffer);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to generate DOCX export',
      });
    }
  };

  router.get('/api/councils/:id/export/docx', handleDocxExport);
  router.post('/api/councils/:id/export/docx', handleDocxExport);

  router.get('/api/councils/:id/export/typst', (req: Request, res: Response) => {
    try {
      const session = resolveExportSession(req.params.id);
      if (!session) {
        res.status(404).json({ error: 'Council session not found' });
        return;
      }
      hydrateCustomCslStylesIntoFormatter();
      const style = normalizeCslStyle(req.query.style, 'ieee');
      const includeReferences = parseIncludeReferencesParam(req.query.includeReferences, true);
      const protocolRecord = resolveLatestProtocolSafe(session.id);
      const protocolEntry = protocolRecord ? toProtocolManifestEntry(protocolRecord) : null;
      const typst = exportReportToTypst(withResolvedCrossRefs(session), style, {
        includeReferences,
        protocol: protocolEntry,
      });
      const slug = safeFileSlug(session.report?.title || session.title || session.id);
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Disposition', `attachment; filename="${slug}-${safeFileSlug(style)}.typ"`);
      res.send(typst);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to generate Typst export',
      });
    }
  });

  router.get('/api/councils/:id/export/ris', (req: Request, res: Response) => {
    try {
      const session = resolveExportSession(req.params.id);
      if (!session) {
        res.status(404).json({ error: 'Council session not found' });
        return;
      }
      const ris = exportEvidenceToRIS(session.evidence ?? []);
      const slug = safeFileSlug(session.report?.title || session.title || session.id);
      res.setHeader('Content-Type', 'application/x-research-info-systems; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Disposition', `attachment; filename="${slug}.ris"`);
      res.send(ris);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to generate RIS export',
      });
    }
  });

  router.get('/api/councils/:id/export/csl-json', (req: Request, res: Response) => {
    try {
      const session = resolveExportSession(req.params.id);
      if (!session) {
        res.status(404).json({ error: 'Council session not found' });
        return;
      }
      const cslJson = serializeEvidenceToCslJson(session.evidence ?? []);
      const slug = safeFileSlug(session.report?.title || session.title || session.id);
      res.setHeader('Content-Type', 'application/vnd.citationstyles.csl+json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Disposition', `attachment; filename="${slug}.csl.json"`);
      res.send(cslJson);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to generate CSL-JSON export',
      });
    }
  });

  router.get('/api/councils/:id/export/proof-bundle', (req: Request, res: Response) => {
    try {
      const session = resolveExportSession(req.params.id);
      if (!session) {
        res.status(404).json({ error: 'Council session not found' });
        return;
      }
      const format = String(req.query.format ?? 'html').trim().toLowerCase();
      const style = normalizeCslStyle(req.query.style, 'apa');
      const includeReferences = parseIncludeReferencesParam(req.query.includeReferences, true);
      const slug = safeFileSlug(session.report?.title || session.title || session.id);
      const protocolRecord = resolveLatestProtocolSafe(session.id);
      const protocolEntry = protocolRecord ? toProtocolManifestEntry(protocolRecord) : null;

      if (format === 'json') {
        const manifest = buildAuditManifest(session, { protocol: protocolEntry });
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Disposition', `attachment; filename="${slug}-audit.json"`);
        res.send(`${JSON.stringify(manifest, null, 2)}\n`);
        return;
      }

      const html = exportAuditProofBundleHtml(session, style, {
        includeReferences,
        protocol: protocolEntry,
      });
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'",
      );
      res.setHeader('Content-Disposition', `attachment; filename="${slug}-proof-bundle.html"`);
      res.send(html);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to generate Audit Proof Bundle',
      });
    }
  });

  router.get('/api/councils/:id/export/share-html', (req: Request, res: Response) => {
    try {
      const session = resolveExportSession(req.params.id);
      if (!session) {
        res.status(404).json({ error: 'Council session not found' });
        return;
      }
      const style = normalizeCslStyle(req.query.style, 'apa');
      const includeReferences = parseIncludeReferencesParam(req.query.includeReferences, true);
      const includeProvenance = parseIncludeReferencesParam(req.query.includeProvenance, true);
      const includeComments = parseIncludeReferencesParam(req.query.includeComments, false);
      const printMode = parseIncludeReferencesParam(req.query.print, false);
      const slug = safeFileSlug(session.report?.title || session.title || session.id);

      const protocolRecord = resolveLatestProtocolSafe(session.id);
      const protocolEntry = protocolRecord ? toProtocolManifestEntry(protocolRecord) : null;
      const protocolMarkdown = protocolRecord ? formatProtocolSummaryMarkdown(protocolRecord) : null;

      let provenance = null;
      if (includeProvenance) {
        try {
          provenance = buildSentenceProvenance(session, { includeNonFactual: false });
        } catch {
          provenance = null;
        }
      }

      const comments =
        includeComments && hasCouncilSessionInDb(session.id)
          ? listReportComments(session.id)
          : [];

      const html = exportShareableReportHtml(session, style, {
        includeReferences,
        includeProvenanceAppendix: includeProvenance,
        includeComments,
        printMode,
        provenance,
        comments,
        protocol: protocolEntry,
        protocolMarkdown,
      });

      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'",
      );
      res.setHeader(
        'Content-Disposition',
        `${printMode ? 'inline' : 'attachment'}; filename="${slug}-share.html"`,
      );
      res.send(html);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to generate shareable HTML export',
      });
    }
  });

  router.get('/api/councils/:id/export/formatted', (req: Request, res: Response) => {
    try {
      const session = resolveExportSession(req.params.id);
      if (!session) {
        res.status(404).json({ error: 'Council session not found' });
        return;
      }
      hydrateCustomCslStylesIntoFormatter();
      const format = String(req.query.format ?? 'md').trim().toLowerCase();
      const style = normalizeCslStyle(req.query.style, 'apa');
      const includeReferences = parseIncludeReferencesParam(req.query.includeReferences, true);
      const slug = safeFileSlug(session.report?.title || session.title || session.id);
      const protocolRecord = resolveLatestProtocolSafe(session.id);
      const protocolEntry = protocolRecord ? toProtocolManifestEntry(protocolRecord) : null;
      const resolvedSession = withResolvedCrossRefs(session);

      if (format === 'tex' || format === 'latex') {
        const tex = exportReportToLaTeX(resolvedSession, style, {
          includeReferences,
          protocol: protocolEntry,
        });
        res.setHeader('Content-Type', 'application/x-tex; charset=utf-8');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Content-Disposition', `attachment; filename="${slug}-${safeFileSlug(style)}.tex"`);
        res.send(tex);
        return;
      }

      if (format === 'bib' || format === 'bibtex') {
        const { bibtex } = exportEvidenceToBibTeX(
          session.evidence ?? [],
          session.report?.title || session.title,
        );
        res.setHeader('Content-Type', 'application/x-bibtex; charset=utf-8');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Content-Disposition', `attachment; filename="${slug}.bib"`);
        res.send(bibtex);
        return;
      }

      const bodyOnly = stripManuscriptReferences(resolvedSession.report?.markdown || '');
      const baseMarkdown = includeReferences
        ? formatReportMarkdownWithCsl(bodyOnly, session.evidence ?? [], style).markdown
        : `${formatInlineCitationsInMarkdown(bodyOnly, session.evidence ?? [], style).markdown}\n`;
      const markdown = protocolRecord
        ? `${baseMarkdown.trimEnd()}\n\n${formatProtocolSummaryMarkdown(protocolRecord)}`
        : baseMarkdown;
      res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Disposition', `attachment; filename="${slug}-${safeFileSlug(style)}.md"`);
      res.send(markdown);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to generate formatted export',
      });
    }
  });

  router.post('/api/councils/:id/forensics', (req: Request, res: Response) => {
    try {
      const session = resolveExportSession(req.params.id);
      if (!session) {
        res.status(404).json({ error: 'Council session not found' });
        return;
      }
      const body = (req.body ?? {}) as {
        markdown?: string;
        alpha?: number;
        grimItems?: number;
        grimTolerance?: number;
        pValueTolerance?: number;
        percentageTolerance?: number;
      };
      const report = runStatisticalForensics({
        markdown: typeof body.markdown === 'string' ? body.markdown : session.report?.markdown || '',
        matrix: session.extractionMatrix,
        alpha: typeof body.alpha === 'number' ? body.alpha : undefined,
        grimItems: typeof body.grimItems === 'number' ? body.grimItems : undefined,
        grimTolerance: typeof body.grimTolerance === 'number' ? body.grimTolerance : undefined,
        pValueTolerance: typeof body.pValueTolerance === 'number' ? body.pValueTolerance : undefined,
        percentageTolerance:
          typeof body.percentageTolerance === 'number' ? body.percentageTolerance : undefined,
      });
      res.json(report);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to run statistical forensics',
      });
    }
  });

  const handleCouncilPackExport = (req: Request, res: Response) => {
    try {
      const session = resolveExportSession(req.params.id);
      if (!session) {
        res.status(404).json({ error: 'Council session not found' });
        return;
      }
      const body = (req.body ?? {}) as {
        discoveryQueries?: CouncilPackDiscoveryQuery[];
        modelLedger?: CouncilPackModelLedgerEntry[];
        nliClaimAudit?: unknown;
        sourceDigests?: CouncilPackSourceDigest[];
        alpha?: number;
        grimItems?: number;
      };
      const forensicsReport = runStatisticalForensics({
        markdown: session.report?.markdown || '',
        matrix: session.extractionMatrix,
        alpha: typeof body.alpha === 'number' ? body.alpha : undefined,
        grimItems: typeof body.grimItems === 'number' ? body.grimItems : undefined,
      });
      const protocolRecord = resolveLatestProtocolSafe(session.id);
      const bundle = buildCouncilPack({
        session,
        forensicsReport,
        discoveryQueries: Array.isArray(body.discoveryQueries) ? body.discoveryQueries : undefined,
        modelLedger: Array.isArray(body.modelLedger) ? body.modelLedger : undefined,
        nliClaimAudit: body.nliClaimAudit,
        sourceDigests: Array.isArray(body.sourceDigests) ? body.sourceDigests : undefined,
        protocol: protocolRecord,
      });
      const slug = safeFileSlug(session.report?.title || session.title || session.id);
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      if (req.method === 'GET' || String(req.query.download ?? '') === '1') {
        res.setHeader('Content-Disposition', `attachment; filename="${slug}.councilpack.json"`);
      }
      res.json(bundle);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to generate .councilpack bundle',
      });
    }
  };

  router.get('/api/councils/:id/export/councilpack', handleCouncilPackExport);
  router.post('/api/councils/:id/export/councilpack', handleCouncilPackExport);

  return router;
}
