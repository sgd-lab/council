import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { getCouncilSession } from '../councilEngine';
import { listLibraryDocuments } from '../libraryDb';
import { normalizeYear } from '../sync/canonicalKey';
import {
  HttpZoteroApiClient,
  InMemoryZoteroApiClient,
  listZoteroSyncStates,
  runZoteroTwoWaySync,
  syncZoteroLocalSnapshotFile,
  type ZoteroApiClient,
  type ZoteroSyncAnnotation,
  type ZoteroSyncItem,
  type ZoteroTwoWaySyncResult,
} from '../sync/zoteroTwoWaySync';
import {
  syncObsidianVault,
  type ObsidianVaultSyncResult,
} from '../sync/obsidianVaultBridge';
import {
  syncOverleafGitFolder,
  type OverleafFigureAsset,
  type OverleafGitSyncResult,
  type OverleafReferenceRecord,
} from '../sync/overleafGitBridge';

const ZoteroSyncBodySchema = z.object({
  mode: z.enum(['web_api', 'local_snapshot', 'inline']).default('web_api'),
  userId: z.string().trim().min(1).optional(),
  groupId: z.string().trim().min(1).optional(),
  apiKey: z.string().trim().min(1).optional(),
  baseUrl: z.string().url().optional(),
  snapshotPath: z.string().trim().min(1).optional(),
  direction: z.enum(['bidirectional', 'pull', 'push']).default('bidirectional'),
  conflictPolicy: z.enum(['local_wins', 'remote_wins', 'manual']).default('manual'),
  councilId: z.string().trim().min(1).optional(),
  collectionId: z.string().trim().min(1).optional(),
  items: z.array(z.unknown()).optional(),
  annotations: z.array(z.unknown()).optional(),
});

const ObsidianSyncBodySchema = z.object({
  vaultDir: z.string().trim().min(1),
  literatureSubdir: z.string().trim().min(1).optional(),
  manuscriptsSubdir: z.string().trim().min(1).optional(),
  direction: z.enum(['bidirectional', 'export', 'import']).default('bidirectional'),
  councilId: z.string().trim().min(1).optional(),
  collectionId: z.string().trim().min(1).optional(),
  manuscripts: z
    .array(
      z.object({
        id: z.string().trim().min(1),
        title: z.string().trim().min(1),
        markdown: z.string(),
        citekeys: z.array(z.string()).optional(),
      }),
    )
    .optional(),
});

const OverleafSyncBodySchema = z.object({
  repoDir: z.string().trim().min(1),
  texFilename: z.string().trim().min(1).optional(),
  bibFilename: z.string().trim().min(1).optional(),
  figuresSubdir: z.string().trim().min(1).optional(),
  direction: z.enum(['export', 'import', 'bidirectional']).default('bidirectional'),
  initGitIfMissing: z.boolean().optional(),
  councilId: z.string().trim().min(1).optional(),
  manuscriptTitle: z.string().trim().optional(),
  manuscriptAuthors: z.array(z.string().trim()).optional(),
  manuscriptMarkdown: z.string().optional(),
  includeLibraryDocuments: z.boolean().optional(),
  references: z
    .array(
      z.object({
        citekey: z.string().optional(),
        canonicalKey: z.string().optional(),
        title: z.string().min(1),
        authors: z.array(z.string()).default([]),
        year: z.number().int().nullable().optional(),
        venue: z.string().nullable().optional(),
        doi: z.string().nullable().optional(),
        arxivId: z.string().nullable().optional(),
        pmid: z.string().nullable().optional(),
        url: z.string().nullable().optional(),
      }),
    )
    .optional(),
  figures: z
    .array(
      z.object({
        filename: z.string().min(1),
        content: z.string(),
        caption: z.string().optional(),
      }),
    )
    .optional(),
});

export interface SyncBridgeTelemetry<T> {
  lastSyncedAt: string | null;
  lastError: string | null;
  lastResult: T | null;
}

export interface SyncStatusSnapshot {
  ok: true;
  libraryDocumentCount: number;
  zoteroTrackedCount: number;
  bridges: {
    zotero: SyncBridgeTelemetry<ZoteroTwoWaySyncResult>;
    obsidian: SyncBridgeTelemetry<ObsidianVaultSyncResult>;
    overleaf: SyncBridgeTelemetry<OverleafGitSyncResult>;
  };
}

export interface SyncRouterDeps {
  zoteroClient?: ZoteroApiClient;
  getSession?: typeof getCouncilSession;
}

export function createSyncRouter(deps: SyncRouterDeps = {}): Router {
  const router = Router();
  const resolveSession = deps.getSession ?? getCouncilSession;

  const telemetry: SyncStatusSnapshot['bridges'] = {
    zotero: { lastSyncedAt: null, lastError: null, lastResult: null },
    obsidian: { lastSyncedAt: null, lastError: null, lastResult: null },
    overleaf: { lastSyncedAt: null, lastError: null, lastResult: null },
  };

  router.get('/api/sync/status', (_req: Request, res: Response) => {
    try {
      const docs = listLibraryDocuments();
      const zoteroStates = listZoteroSyncStates();
      const payload: SyncStatusSnapshot = {
        ok: true,
        libraryDocumentCount: docs.length,
        zoteroTrackedCount: zoteroStates.length,
        bridges: telemetry,
      };
      res.json(payload);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to read sync status.',
      });
    }
  });

  router.post('/api/sync/zotero', async (req: Request, res: Response) => {
    const parsed = ZoteroSyncBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid Zotero sync request.',
        details: parsed.error.issues,
      });
      return;
    }

    const body = parsed.data;
    try {
      let result: ZoteroTwoWaySyncResult;

      if (body.mode === 'local_snapshot') {
        if (!body.snapshotPath) {
          res.status(400).json({ error: 'snapshotPath is required for local_snapshot mode.' });
          return;
        }
        result = await syncZoteroLocalSnapshotFile({
          snapshotPath: body.snapshotPath,
          conflictPolicy: body.conflictPolicy,
          direction: body.direction,
          councilId: body.councilId,
          collectionId: body.collectionId,
        });
      } else if (body.mode === 'inline') {
        const client =
          deps.zoteroClient ??
          new InMemoryZoteroApiClient({
            items: (body.items ?? []) as ZoteroSyncItem[],
            annotations: (body.annotations ?? []) as ZoteroSyncAnnotation[],
          });
        result = await runZoteroTwoWaySync({
          client,
          conflictPolicy: body.conflictPolicy,
          direction: body.direction,
          councilId: body.councilId,
          collectionId: body.collectionId,
        });
      } else {
        const client =
          deps.zoteroClient ??
          new HttpZoteroApiClient({
            userId: body.userId,
            groupId: body.groupId,
            apiKey: body.apiKey,
            baseUrl: body.baseUrl,
          });
        result = await runZoteroTwoWaySync({
          client,
          conflictPolicy: body.conflictPolicy,
          direction: body.direction,
          councilId: body.councilId,
          collectionId: body.collectionId,
        });
      }

      telemetry.zotero = {
        lastSyncedAt: result.syncedAt,
        lastError: null,
        lastResult: result,
      };
      res.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Zotero sync failed.';
      telemetry.zotero.lastError = message;
      res.status(400).json({ error: message });
    }
  });

  router.post('/api/sync/obsidian', (req: Request, res: Response) => {
    const parsed = ObsidianSyncBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid Obsidian sync request.',
        details: parsed.error.issues,
      });
      return;
    }

    const body = parsed.data;
    try {
      const manuscripts = body.manuscripts ? [...body.manuscripts] : [];
      if (body.councilId && manuscripts.length === 0) {
        const session = resolveSession(body.councilId);
        if (session?.report?.markdown) {
          manuscripts.push({
            id: session.id,
            title: session.report.title || session.title || session.id,
            markdown: session.report.markdown,
          });
        }
      }

      const result = syncObsidianVault({
        vaultDir: body.vaultDir,
        literatureSubdir: body.literatureSubdir,
        manuscriptsSubdir: body.manuscriptsSubdir,
        direction: body.direction,
        councilId: body.councilId,
        collectionId: body.collectionId,
        manuscripts,
      });

      telemetry.obsidian = {
        lastSyncedAt: result.syncedAt,
        lastError: null,
        lastResult: result,
      };
      res.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Obsidian vault sync failed.';
      telemetry.obsidian.lastError = message;
      res.status(400).json({ error: message });
    }
  });

  router.post('/api/sync/overleaf', (req: Request, res: Response) => {
    const parsed = OverleafSyncBodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid Overleaf sync request.',
        details: parsed.error.issues,
      });
      return;
    }

    const body = parsed.data;
    try {
      let manuscriptTitle = body.manuscriptTitle;
      let manuscriptMarkdown = body.manuscriptMarkdown;
      const references: OverleafReferenceRecord[] = [...(body.references ?? [])];

      if (body.councilId) {
        const session = resolveSession(body.councilId);
        if (!session) {
          res.status(404).json({ error: `Council session ${body.councilId} not found.` });
          return;
        }
        if (!manuscriptTitle) {
          manuscriptTitle = session.report?.title || session.title || session.id;
        }
        if (manuscriptMarkdown === undefined && session.report?.markdown) {
          manuscriptMarkdown = session.report.markdown;
        }
        for (const ev of session.evidence ?? []) {
          references.push({
            title: ev.title,
            authors: ev.authors ?? [],
            year: normalizeYear(ev.publishedDate),
            venue: ev.venue ?? null,
            doi: ev.doi ?? null,
            url: ev.url ?? null,
          });
        }
      }

      const figures: OverleafFigureAsset[] = (body.figures ?? []).map((f) => ({
        filename: f.filename,
        content: f.content,
        caption: f.caption,
      }));

      const result = syncOverleafGitFolder({
        repoDir: body.repoDir,
        texFilename: body.texFilename,
        bibFilename: body.bibFilename,
        figuresSubdir: body.figuresSubdir,
        direction: body.direction,
        initGitIfMissing: body.initGitIfMissing,
        manuscriptTitle,
        manuscriptAuthors: body.manuscriptAuthors,
        manuscriptMarkdown,
        includeLibraryDocuments: body.includeLibraryDocuments,
        references,
        figures,
      });

      telemetry.overleaf = {
        lastSyncedAt: result.syncedAt,
        lastError: null,
        lastResult: result,
      };
      res.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Overleaf Git folder sync failed.';
      telemetry.overleaf.lastError = message;
      res.status(400).json({ error: message });
    }
  });

  return router;
}
