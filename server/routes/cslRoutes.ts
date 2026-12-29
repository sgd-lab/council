import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { parseCustomCslXml } from '../engine/customCslParser';
import {
  deleteCustomCslStyle,
  hydrateCustomCslStylesIntoFormatter,
  listCustomCslStyles,
  upsertCustomCslStyle,
} from '../customCslStore';
import { formatCitationGroup, formatReferenceEntry } from '../../src/council/cslFormatter';
import type { CslStyleId, EvidenceRecord } from '../../src/council/types';

const UploadCslBodySchema = z.object({
  xml: z.string().min(20, 'Please provide valid CSL XML content.').max(524_288),
  filename: z.string().trim().max(240).optional(),
});

const SAMPLE_PREVIEW_EVIDENCE: EvidenceRecord = {
  id: 'ev-1',
  provider: 'vault_rag',
  query: 'sample',
  title: 'Grid Storage Economics Across Urban Decarbonization Corridors',
  url: 'https://doi.org/10.1000/grid.2025.01',
  rawSnippet: 'Sample citation preview.',
  extractedFacts: [],
  retrievedBy: 'library',
  retrievedAt: '2025-05-01T00:00:00.000Z',
  authors: ['Elena Vance', 'Marcus Chen'],
  publicationYear: 2025,
  venue: 'Journal of Energy Systems',
  doi: '10.1000/grid.2025.01',
};

function buildPreviewForStyle(styleId: CslStyleId): { inlineSample: string; bibliographySample: string } {
  return {
    inlineSample: formatCitationGroup([{ ev: SAMPLE_PREVIEW_EVIDENCE, refNum: 1 }], styleId),
    bibliographySample: formatReferenceEntry(SAMPLE_PREVIEW_EVIDENCE, styleId, 1),
  };
}

export function createCslRoutes(): Router {
  const router = Router();

  router.get('/', (_req: Request, res: Response) => {
    try {
      const styles = hydrateCustomCslStylesIntoFormatter();
      res.json({
        ok: true,
        styles: styles.map((style) => ({
          ...style,
          preview: buildPreviewForStyle(style.id as CslStyleId),
        })),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to list custom citation styles.',
      });
    }
  });

  router.post('/', (req: Request, res: Response) => {
    const parsedBody = UploadCslBodySchema.safeParse(req.body);
    if (!parsedBody.success) {
      const first = parsedBody.error.issues[0];
      res.status(400).json({
        error: first?.message || 'Invalid CSL upload payload.',
      });
      return;
    }

    try {
      const parsedCsl = parseCustomCslXml(parsedBody.data.xml, parsedBody.data.filename);
      const { style, created } = upsertCustomCslStyle(parsedCsl);
      res.status(created ? 201 : 200).json({
        ok: true,
        created,
        style: {
          ...style,
          preview: buildPreviewForStyle(style.id as CslStyleId),
        },
      });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Unable to parse CSL style file.',
      });
    }
  });

  router.delete('/:styleId', (req: Request, res: Response) => {
    const rawId = req.params.styleId;
    const styleId = (Array.isArray(rawId) ? rawId[0] : rawId ?? '').trim();
    if (!styleId || !styleId.startsWith('custom:')) {
      res.status(400).json({ error: 'Only custom uploaded citation styles can be deleted.' });
      return;
    }
    try {
      const deleted = deleteCustomCslStyle(styleId);
      if (!deleted) {
        res.status(404).json({ error: 'Custom citation style not found.' });
        return;
      }
      res.json({ ok: true, id: styleId, remaining: listCustomCslStyles().length });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to delete custom citation style.',
      });
    }
  });

  return router;
}
