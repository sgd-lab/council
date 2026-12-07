import { Router, type Request, type Response } from 'express';
import { getCouncilSession } from '../councilEngine';
import { exportReportToDocxBuffer } from '../docxExporter';
import {
  exportEvidenceToRIS,
  formatReportMarkdownWithCsl,
  normalizeCslStyle,
  serializeEvidenceToCslJson,
} from '../../src/council/cslFormatter';
import {
  buildAuditManifest,
  exportAuditProofBundleHtml,
  exportEvidenceToBibTeX,
  exportReportToLaTeX,
  exportReportToTypst,
} from '../../src/council/scholarlyExport';

function safeFileSlug(raw: string): string {
  return (
    raw
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'council-report'
  );
}

export function createExportRouter(): Router {
  const router = Router();

  // Native Word .docx export with CSL citation formatting
  router.get('/api/councils/:id/export/docx', async (req: Request, res: Response) => {
    try {
      const session = getCouncilSession(req.params.id);
      if (!session) {
        res.status(404).json({ error: 'Council session not found' });
        return;
      }
      const style = normalizeCslStyle(req.query.style, 'apa');
      const buffer = await exportReportToDocxBuffer(session, style);
      const slug = safeFileSlug(session.report?.title || session.title || session.id);
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      );
      res.setHeader('Content-Disposition', `attachment; filename="${slug}-${style}.docx"`);
      res.send(buffer);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to generate DOCX export',
      });
    }
  });

  // Typst (.typ) publication manuscript export
  router.get('/api/councils/:id/export/typst', (req: Request, res: Response) => {
    try {
      const session = getCouncilSession(req.params.id);
      if (!session) {
        res.status(404).json({ error: 'Council session not found' });
        return;
      }
      const style = normalizeCslStyle(req.query.style, 'ieee');
      const typst = exportReportToTypst(session, style);
      const slug = safeFileSlug(session.report?.title || session.title || session.id);
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${slug}-${style}.typ"`);
      res.send(typst);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to generate Typst export',
      });
    }
  });

  // Standard RIS reference library export (EndNote / Zotero / Mendeley)
  router.get('/api/councils/:id/export/ris', (req: Request, res: Response) => {
    try {
      const session = getCouncilSession(req.params.id);
      if (!session) {
        res.status(404).json({ error: 'Council session not found' });
        return;
      }
      const ris = exportEvidenceToRIS(session.evidence ?? []);
      const slug = safeFileSlug(session.report?.title || session.title || session.id);
      res.setHeader('Content-Type', 'application/x-research-info-systems; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${slug}.ris"`);
      res.send(ris);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to generate RIS export',
      });
    }
  });

  // CSL-JSON v1.0 reference library export
  router.get('/api/councils/:id/export/csl-json', (req: Request, res: Response) => {
    try {
      const session = getCouncilSession(req.params.id);
      if (!session) {
        res.status(404).json({ error: 'Council session not found' });
        return;
      }
      const cslJson = serializeEvidenceToCslJson(session.evidence ?? []);
      const slug = safeFileSlug(session.report?.title || session.title || session.id);
      res.setHeader('Content-Type', 'application/vnd.citationstyles.csl+json; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${slug}.csl.json"`);
      res.send(cslJson);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to generate CSL-JSON export',
      });
    }
  });

  // Verifiable Research Dossier (Audit Proof Bundle HTML or audit.json)
  router.get('/api/councils/:id/export/proof-bundle', (req: Request, res: Response) => {
    try {
      const session = getCouncilSession(req.params.id);
      if (!session) {
        res.status(404).json({ error: 'Council session not found' });
        return;
      }
      const format = String(req.query.format ?? 'html').trim().toLowerCase();
      const style = normalizeCslStyle(req.query.style, 'apa');
      const slug = safeFileSlug(session.report?.title || session.title || session.id);

      if (format === 'json') {
        const manifest = buildAuditManifest(session);
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${slug}-audit.json"`);
        res.send(`${JSON.stringify(manifest, null, 2)}\n`);
        return;
      }

      const html = exportAuditProofBundleHtml(session, style);
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${slug}-proof-bundle.html"`);
      res.send(html);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to generate Audit Proof Bundle',
      });
    }
  });

  // CSL-formatted Markdown, LaTeX, or BibTeX export
  router.get('/api/councils/:id/export/formatted', (req: Request, res: Response) => {
    try {
      const session = getCouncilSession(req.params.id);
      if (!session) {
        res.status(404).json({ error: 'Council session not found' });
        return;
      }
      const format = String(req.query.format ?? 'md').trim().toLowerCase();
      const style = normalizeCslStyle(req.query.style, 'apa');
      const slug = safeFileSlug(session.report?.title || session.title || session.id);

      if (format === 'tex' || format === 'latex') {
        const tex = exportReportToLaTeX(session, style);
        res.setHeader('Content-Type', 'application/x-tex; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${slug}-${style}.tex"`);
        res.send(tex);
        return;
      }

      if (format === 'bib' || format === 'bibtex') {
        const { bibtex } = exportEvidenceToBibTeX(
          session.evidence ?? [],
          session.report?.title || session.title,
        );
        res.setHeader('Content-Type', 'application/x-bibtex; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${slug}.bib"`);
        res.send(bibtex);
        return;
      }

      const { markdown } = formatReportMarkdownWithCsl(
        session.report?.markdown || '',
        session.evidence ?? [],
        style,
      );
      res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${slug}-${style}.md"`);
      res.send(markdown);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to generate formatted export',
      });
    }
  });

  return router;
}
