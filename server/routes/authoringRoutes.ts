import express from 'express';
import { z } from 'zod';
import type { CouncilSession, EvidenceRecord } from '../../src/council/types';
import { countMarkdownWords } from '../../src/council/protocol';
import { createCouncilSession, getCouncilSession } from '../councilEngine';
import {
  getLibraryDocumentDetail,
  listLibraryDocuments,
  setDocumentCouncilLink,
} from '../libraryDb';
import {
  cleanupUploadedFiles,
  createDiskUploadMiddleware,
  readMulterFileBuffer,
} from '../uploadTemp';
import { loadCouncilSession, saveCouncilSession } from '../workspaceStore';
import { parseImportedManuscript } from '../engine/manuscriptImporter';

const MAX_MANUSCRIPT_BYTES = 25 * 1024 * 1024;

const LinkLibraryDocSchema = z.object({
  docId: z.string().trim().min(1, 'docId is required').max(200),
  pageNumber: z.number().int().min(1).max(100_000).optional(),
  excerpt: z.string().max(4000).optional(),
});

const CommitImportedManuscriptSchema = z.object({
  title: z.string().trim().min(1, 'Title is required').max(140),
  markdown: z.string().max(2_000_000),
  mode: z.enum(['new', 'replace']).default('new'),
  councilId: z.string().trim().max(200).optional(),
  matchedLibraryDocIds: z.array(z.string().trim().min(1).max(200)).max(200).optional(),
});

function nextEvidenceId(evidence: EvidenceRecord[]): string {
  let maxNum = 0;
  for (const ev of evidence) {
    const match = ev.id.match(/^ev-(\d+)$/);
    if (match) {
      const n = Number(match[1]);
      if (Number.isFinite(n) && n > maxNum) maxNum = n;
    }
  }
  return `ev-${maxNum + 1}`;
}

function attachLibraryDocToSession(
  session: CouncilSession,
  docId: string,
  opts?: { pageNumber?: number; excerpt?: string },
): { evidence: EvidenceRecord; created: boolean } | null {
  const existing = session.evidence.find((ev) => ev.vaultDocId === docId);
  if (existing) {
    if (opts?.excerpt && !existing.rawSnippet) {
      existing.rawSnippet = opts.excerpt;
    }
    return { evidence: existing, created: false };
  }

  const doc = getLibraryDocumentDetail(docId);
  if (!doc) return null;

  const pageExcerpt =
    opts?.excerpt?.trim() ||
    (opts?.pageNumber
      ? doc.pages.find((p) => p.pageNumber === opts.pageNumber)?.text?.slice(0, 600)
      : doc.executiveSummary || doc.pages[0]?.text?.slice(0, 600)) ||
    '';

  const resolvedUrl =
    doc.sourceUrl ||
    (doc.doi ? `https://doi.org/${doc.doi}` : '') ||
    (doc.arxivId ? `https://arxiv.org/abs/${doc.arxivId}` : '') ||
    `library://${doc.id}`;

  const evidence: EvidenceRecord = {
    id: nextEvidenceId(session.evidence),
    title: doc.title,
    url: resolvedUrl,
    provider: 'vault_rag',
    query: `library:${doc.id}`,
    rawSnippet: pageExcerpt,
    extractedFacts: [],
    retrievedBy: 'user',
    retrievedAt: new Date().toISOString(),
    authors: doc.authors && doc.authors.length > 0 ? [...doc.authors] : undefined,
    publishedDate: doc.year ? String(doc.year) : undefined,
    publicationYear: doc.year ?? undefined,
    venue: doc.venue ?? undefined,
    doi: doc.doi ?? undefined,
    arxivId: doc.arxivId ?? undefined,
    pmid: doc.pmid ?? undefined,
    vaultDocId: doc.id,
    vaultPageNumber: opts?.pageNumber,
    epistemicTier: 1,
  };

  session.evidence.push(evidence);
  try {
    setDocumentCouncilLink(doc.id, session.id, true);
  } catch {
    // Non-fatal if council link already exists
  }
  return { evidence, created: true };
}

export function createAuthoringRouter(): express.Router {
  const router = express.Router();
  const upload = createDiskUploadMiddleware({
    maxFileBytes: MAX_MANUSCRIPT_BYTES,
    maxFiles: 1,
  });

  // Link a Library paper into a Council session's evidence ledger for inline @ citations or PDF quote sends
  router.post('/api/councils/:id/evidence/from-library', (req, res) => {
    const parsed = LinkLibraryDocSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid request payload.' });
      return;
    }

    const councilId = String(req.params.id || '').trim();
    const session = getCouncilSession(councilId) ?? loadCouncilSession(councilId);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }

    const attached = attachLibraryDocToSession(session, parsed.data.docId, {
      pageNumber: parsed.data.pageNumber,
      excerpt: parsed.data.excerpt,
    });
    if (!attached) {
      res.status(404).json({ error: 'Library document not found.' });
      return;
    }

    session.updatedAt = new Date().toISOString();
    saveCouncilSession(session);
    res.json({
      session,
      evidence: attached.evidence,
      created: attached.created,
    });
  });

  // Preview an imported .docx, .md, or .tex manuscript before creating/replacing a draft
  router.post('/api/councils/import-manuscript/preview', upload.single('file'), async (req, res) => {
    const file = req.file;
    try {
      if (!file) {
        res.status(400).json({ error: 'Please upload a .docx, .md, or .tex manuscript file.' });
        return;
      }
      const buffer = await readMulterFileBuffer(file);
      const libraryDocs = listLibraryDocuments();
      const preview = await parseImportedManuscript(
        buffer,
        file.originalname || 'manuscript.md',
        libraryDocs,
      );
      res.json({ preview });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to parse manuscript file.';
      res.status(400).json({ error: message });
    } finally {
      if (file) {
        await cleanupUploadedFiles([file]);
      }
    }
  });

  // Commit a previewed manuscript as a new draft session or replace the active draft
  router.post('/api/councils/import-manuscript/commit', (req, res) => {
    const parsed = CommitImportedManuscriptSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid manuscript payload.' });
      return;
    }

    const { title, markdown, mode, councilId, matchedLibraryDocIds = [] } = parsed.data;
    const now = new Date().toISOString();
    let session: CouncilSession | null = null;

    if (mode === 'replace' && councilId) {
      session = getCouncilSession(councilId) ?? loadCouncilSession(councilId);
      if (!session) {
        res.status(404).json({ error: 'Target manuscript session not found.' });
        return;
      }
      session.title = title;
      session.report = {
        title,
        markdown,
        updatedAt: now,
        revision: (session.report?.revision ?? 0) + 1,
        wordCount: countMarkdownWords(markdown),
        editedByUser: true,
      };
      session.updatedAt = now;
    } else {
      session = createCouncilSession({
        title,
        researchBrief: `Imported manuscript: ${title}`,
        autoRun: false,
      });
      session.report = {
        title,
        markdown,
        updatedAt: now,
        revision: 1,
        wordCount: countMarkdownWords(markdown),
        editedByUser: true,
      };
      session.orchestrationStage = 'done';
      session.status = 'done';
      session.updatedAt = now;
    }

    let linkedEvidenceCount = 0;
    for (const docId of matchedLibraryDocIds) {
      const attached = attachLibraryDocToSession(session, docId);
      if (attached?.created) {
        linkedEvidenceCount += 1;
      }
    }

    saveCouncilSession(session);
    res.status(mode === 'replace' ? 200 : 201).json({
      session,
      linkedEvidenceCount,
    });
  });

  return router;
}
