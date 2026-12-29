import express from 'express';
import { z } from 'zod';
import {
  createReportComment,
  deleteReportComment,
  getAppSetting,
  getReportCommentById,
  hasCouncilSessionInDb,
  listReportComments,
  loadCouncilSessionFromDb,
  saveCouncilSessionToDb,
  setAppSetting,
  threadReportComments,
  updateReportComment,
} from '../chatsDb';
import { getCouncilSession, updateReportMarkdown, withSessionLock } from '../councilEngine';
import {
  compareRevisions,
  labelRevisionSnapshot,
  resolveRevisionSnapshot,
  saveReportRevisionSnapshot,
} from '../revisionsDb';
import { countMarkdownWords } from '../../src/council/protocol';
import type {
  CouncilSession,
  ReportCommentStatus,
  ReportCommentsCounts,
  ReportRevisionSnapshot,
} from '../../src/council/types';

const CreateCommentSchema = z.object({
  parentId: z.string().trim().min(1).max(128).nullable().optional(),
  sectionId: z.string().trim().min(1).max(128).nullable().optional(),
  anchorText: z.string().max(4000).optional(),
  kind: z.enum(['comment', 'suggestion']).optional(),
  body: z.string().trim().min(1).max(8000),
  suggestedText: z.string().max(8000).nullable().optional(),
  authorName: z.string().trim().min(1).max(80).optional(),
  persistAuthorName: z.boolean().optional(),
});

const UpdateCommentSchema = z.object({
  body: z.string().trim().min(1).max(8000).optional(),
  suggestedText: z.string().max(8000).nullable().optional(),
  anchorText: z.string().max(4000).optional(),
  sectionId: z.string().trim().min(1).max(128).nullable().optional(),
  status: z.enum(['open', 'resolved', 'accepted', 'dismissed']).optional(),
  action: z.enum(['accept', 'resolve', 'reopen', 'dismiss']).optional(),
  authorName: z.string().trim().min(1).max(80).optional(),
});

const CreateSnapshotSchema = z.object({
  label: z.string().trim().min(1).max(120),
  note: z.string().max(300).optional(),
  author: z.string().trim().min(1).max(80).optional(),
  markdown: z.string().optional(),
});

const LabelRevisionSchema = z.object({
  label: z.string().trim().min(1).max(120),
});

const DEFAULT_LOCAL_AUTHOR = 'Local Reviewer';
const AUTHOR_SETTING_KEY = 'collab.localAuthorName';

function getLocalAuthorName(): string {
  try {
    const saved = getAppSetting<string>(AUTHOR_SETTING_KEY);
    if (typeof saved === 'string' && saved.trim()) {
      return saved.trim().slice(0, 80);
    }
  } catch {
    // ignore setting lookup failures
  }
  return DEFAULT_LOCAL_AUTHOR;
}

function resolveSession(id: string): CouncilSession | null {
  const cleanId = id.trim();
  if (!cleanId) return null;
  const mem = getCouncilSession(cleanId);
  if (mem) return mem;
  if (hasCouncilSessionInDb(cleanId)) {
    return loadCouncilSessionFromDb(cleanId);
  }
  return null;
}

function computeCounts(councilId: string): ReportCommentsCounts {
  const all = listReportComments(councilId);
  const counts: ReportCommentsCounts = {
    total: all.length,
    open: 0,
    resolved: 0,
    accepted: 0,
    dismissed: 0,
  };
  for (const c of all) {
    counts[c.status] += 1;
  }
  return counts;
}

function escapeRegExp(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Replaces the anchored excerpt cleanly in markdown. Tries an exact match first,
 * then falls back to whitespace-normalized matching so minor wrapping differences
 * do not break legitimate suggestion acceptance.
 */
function applySuggestionReplacement(
  markdown: string,
  anchorText: string,
  suggestedText: string,
): { ok: true; nextMarkdown: string } | { ok: false; reason: string } {
  const anchor = anchorText;
  if (!anchor || !anchor.trim()) {
    return {
      ok: false,
      reason: 'This suggestion has no anchor text to match in the current report draft.',
    };
  }
  const exactIdx = markdown.indexOf(anchor);
  if (exactIdx !== -1) {
    const nextMarkdown =
      markdown.slice(0, exactIdx) + suggestedText + markdown.slice(exactIdx + anchor.length);
    return { ok: true, nextMarkdown };
  }

  const tokens = anchor.trim().split(/\s+/).filter(Boolean);
  if (tokens.length > 0 && tokens.length <= 200) {
    const flexPattern = tokens.map(escapeRegExp).join('\\s+');
    const re = new RegExp(flexPattern);
    const match = re.exec(markdown);
    if (match && match.index !== undefined) {
      const nextMarkdown =
        markdown.slice(0, match.index) +
        suggestedText +
        markdown.slice(match.index + match[0].length);
      return { ok: true, nextMarkdown };
    }
  }

  return {
    ok: false,
    reason:
      'Could not locate the anchored text in the current report draft — it may have already been edited or removed.',
  };
}

function parseStatusFilter(raw: unknown): ReportCommentStatus | 'all' {
  const val = String(raw ?? 'all').trim().toLowerCase();
  if (val === 'open' || val === 'resolved' || val === 'accepted' || val === 'dismissed') {
    return val;
  }
  return 'all';
}

export function createCollabRouter(options?: {
  sessionResolver?: (id: string) => CouncilSession | null;
}): express.Router {
  const router = express.Router();
  const getSession = options?.sessionResolver ?? resolveSession;

  // -------------------------------------------------------------------------
  // Comments & Suggestions CRUD + Accept Workflow
  // -------------------------------------------------------------------------

  router.get('/api/councils/:id/comments', (req, res) => {
    const councilId = String(req.params.id ?? '').trim();
    const session = getSession(councilId);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    try {
      const status = parseStatusFilter(req.query.status);
      const sectionId =
        typeof req.query.sectionId === 'string' && req.query.sectionId.trim()
          ? req.query.sectionId.trim()
          : undefined;
      const persisted = hasCouncilSessionInDb(councilId);
      const comments = persisted
        ? listReportComments(councilId, { status, sectionId })
        : [];
      const threads = threadReportComments(comments);
      const counts = persisted
        ? computeCounts(councilId)
        : { total: 0, open: 0, resolved: 0, accepted: 0, dismissed: 0 };
      res.json({
        councilId,
        comments,
        threads,
        counts,
        localAuthorName: getLocalAuthorName(),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to list report comments.',
      });
    }
  });

  router.post('/api/councils/:id/comments', (req, res) => {
    const councilId = String(req.params.id ?? '').trim();
    const session = getSession(councilId);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    if (!hasCouncilSessionInDb(councilId)) {
      res.status(409).json({
        error: 'Council session is not persisted in chats.db; cannot save report comments.',
      });
      return;
    }
    const parsed = CreateCommentSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid comment payload.',
        issues: parsed.error.issues,
      });
      return;
    }

    const kind = parsed.data.kind ?? 'comment';
    if (kind === 'suggestion' && (parsed.data.suggestedText === undefined || parsed.data.suggestedText === null)) {
      res.status(400).json({
        error: 'Suggestions must include suggestedText.',
      });
      return;
    }

    const authorName = parsed.data.authorName?.trim() || getLocalAuthorName();
    try {
      if (parsed.data.persistAuthorName && parsed.data.authorName?.trim()) {
        setAppSetting(AUTHOR_SETTING_KEY, authorName);
      }
      const comment = createReportComment({
        councilId,
        parentId: parsed.data.parentId ?? null,
        sectionId: parsed.data.sectionId ?? null,
        anchorText: parsed.data.anchorText ?? '',
        kind,
        body: parsed.data.body,
        suggestedText: kind === 'suggestion' ? parsed.data.suggestedText ?? '' : null,
        authorName,
      });
      const counts = computeCounts(councilId);
      res.status(201).json({ comment, counts, localAuthorName: getLocalAuthorName() });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to create report comment.';
      const statusCode = /not found/i.test(msg) ? 404 : 500;
      res.status(statusCode).json({ error: msg });
    }
  });

  router.patch('/api/councils/:id/comments/:commentId', async (req, res) => {
    const councilId = String(req.params.id ?? '').trim();
    const commentId = String(req.params.commentId ?? '').trim();
    const session = getSession(councilId);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    if (!hasCouncilSessionInDb(councilId)) {
      res.status(409).json({
        error: 'Council session is not persisted in chats.db; cannot update report comments.',
      });
      return;
    }
    const existing = getReportCommentById(councilId, commentId);
    if (!existing) {
      res.status(404).json({ error: 'Comment not found.' });
      return;
    }

    const parsed = UpdateCommentSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid comment update payload.',
        issues: parsed.error.issues,
      });
      return;
    }

    const action = parsed.data.action;
    let targetStatus: ReportCommentStatus | undefined = parsed.data.status;
    if (action === 'accept') targetStatus = 'accepted';
    else if (action === 'resolve') targetStatus = 'resolved';
    else if (action === 'reopen') targetStatus = 'open';
    else if (action === 'dismiss') targetStatus = 'dismissed';

    const shouldAccept = targetStatus === 'accepted' && existing.status !== 'accepted';

    try {
      const outcome = await withSessionLock(councilId, () => {
        const latestExisting = getReportCommentById(councilId, commentId);
        if (!latestExisting) {
          return { errorStatus: 404 as const, errorBody: { error: 'Comment not found.' } };
        }
        const shouldAcceptLocked = targetStatus === 'accepted' && latestExisting.status !== 'accepted';
        let updatedSession: CouncilSession | null = null;
        let snapshot: ReportRevisionSnapshot | null = null;
        let applied = false;

        if (shouldAcceptLocked) {
          if (latestExisting.kind !== 'suggestion') {
            return {
              errorStatus: 400 as const,
              errorBody: {
                error: 'Only suggestions can be accepted. Use status "resolved" for comments.',
              },
            };
          }
          const anchorToUse = parsed.data.anchorText ?? latestExisting.anchorText;
          const replacementToUse =
            parsed.data.suggestedText !== undefined
              ? parsed.data.suggestedText
              : latestExisting.suggestedText;

          if (replacementToUse === null || replacementToUse === undefined) {
            return {
              errorStatus: 400 as const,
              errorBody: { error: 'Suggestion has no suggestedText to apply.' },
            };
          }

          const latestSession = getSession(councilId);
          if (!latestSession) {
            return { errorStatus: 404 as const, errorBody: { error: 'Council session not found.' } };
          }
          const currentMarkdown = latestSession.report?.markdown ?? '';
          const replaced = applySuggestionReplacement(
            currentMarkdown,
            anchorToUse,
            replacementToUse,
          );
          if (!replaced.ok) {
            return {
              errorStatus: 409 as const,
              errorBody: { error: replaced.reason, code: 'ANCHOR_NOT_FOUND' },
            };
          }

          const labelText = `Accepted suggestion (${latestExisting.authorName}): ${latestExisting.body.slice(0, 60)}`.slice(
            0,
            120,
          );
          const memSession = getCouncilSession(councilId);
          if (memSession) {
            updatedSession = updateReportMarkdown(memSession, replaced.nextMarkdown);
            saveCouncilSessionToDb(updatedSession);
            snapshot =
              labelRevisionSnapshot(councilId, updatedSession.report.revision, labelText) ??
              saveReportRevisionSnapshot({
                councilId,
                revision: updatedSession.report.revision,
                markdown: replaced.nextMarkdown,
                label: labelText,
                author: parsed.data.authorName || latestExisting.authorName,
                summary: `Applied suggestion ${latestExisting.id}`,
              });
          } else {
            const nextRevision = (latestSession.report?.revision ?? 0) + 1;
            const now = new Date().toISOString();
            updatedSession = {
              ...latestSession,
              updatedAt: now,
              report: {
                ...latestSession.report,
                markdown: replaced.nextMarkdown,
                revision: nextRevision,
                wordCount: countMarkdownWords(replaced.nextMarkdown),
                updatedAt: now,
                editedByUser: true,
              },
            };
            saveCouncilSessionToDb(updatedSession);
            snapshot = saveReportRevisionSnapshot({
              councilId,
              revision: nextRevision,
              markdown: replaced.nextMarkdown,
              label: labelText,
              author: parsed.data.authorName || latestExisting.authorName,
              summary: `Applied suggestion ${latestExisting.id}`,
            });
          }
          applied = true;
        }

        const comment = updateReportComment(councilId, commentId, {
          body: parsed.data.body,
          suggestedText: parsed.data.suggestedText,
          anchorText: parsed.data.anchorText,
          sectionId: parsed.data.sectionId,
          status: targetStatus,
        });
        return { comment, updatedSession, snapshot, applied };
      });

      if ('errorStatus' in outcome && outcome.errorStatus !== undefined) {
        res.status(outcome.errorStatus).json(outcome.errorBody);
        return;
      }
      const { comment, updatedSession, snapshot, applied } = outcome;

      const counts = computeCounts(councilId);
      res.json({
        comment,
        counts,
        applied,
        ...(updatedSession ? { session: updatedSession } : {}),
        ...(snapshot ? { snapshot } : {}),
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to update report comment.',
      });
    }
  });

  router.delete('/api/councils/:id/comments/:commentId', (req, res) => {
    const councilId = String(req.params.id ?? '').trim();
    const commentId = String(req.params.commentId ?? '').trim();
    const session = getSession(councilId);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    if (!hasCouncilSessionInDb(councilId)) {
      res.status(404).json({ error: 'Comment not found.' });
      return;
    }
    try {
      const deleted = deleteReportComment(councilId, commentId);
      if (!deleted) {
        res.status(404).json({ error: 'Comment not found.' });
        return;
      }
      res.json({ deleted: true, commentId, counts: computeCounts(councilId) });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to delete report comment.',
      });
    }
  });

  // -------------------------------------------------------------------------
  // Named Snapshots & Revision Compare (literal routes before :revision!)
  // -------------------------------------------------------------------------

  router.post('/api/councils/:id/revisions/snapshot', (req, res) => {
    const councilId = String(req.params.id ?? '').trim();
    const session = getSession(councilId);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const parsed = CreateSnapshotSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid snapshot payload. A non-empty label is required.',
        issues: parsed.error.issues,
      });
      return;
    }
    try {
      const markdown =
        typeof parsed.data.markdown === 'string'
          ? parsed.data.markdown
          : session.report?.markdown ?? '';
      const snapshot = saveReportRevisionSnapshot({
        councilId,
        revision: session.report?.revision ?? 1,
        markdown,
        label: parsed.data.label,
        author: parsed.data.author?.trim() || getLocalAuthorName(),
        summary: parsed.data.note?.trim() || undefined,
      });
      res.status(201).json({ snapshot });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to save named snapshot.',
      });
    }
  });

  router.get('/api/councils/:id/revisions/compare', (req, res) => {
    const councilId = String(req.params.id ?? '').trim();
    const session = getSession(councilId);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const fromRev = String(req.query.from ?? '').trim();
    const toRev = String(req.query.to ?? '').trim();
    if (!fromRev || !toRev) {
      res.status(400).json({
        error: 'Both "from" and "to" query parameters are required.',
      });
      return;
    }
    try {
      const result = compareRevisions(councilId, fromRev, toRev);
      if (!result) {
        const fromExists = Boolean(resolveRevisionSnapshot(councilId, fromRev));
        const toExists = Boolean(resolveRevisionSnapshot(councilId, toRev));
        res.status(404).json({
          error: !fromExists && !toExists
            ? `Neither revision "${fromRev}" nor "${toRev}" was found.`
            : !fromExists
              ? `Source revision "${fromRev}" was not found.`
              : `Target revision "${toRev}" was not found.`,
        });
        return;
      }
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to compare revisions.',
      });
    }
  });

  router.patch('/api/councils/:id/revisions/:revision', (req, res) => {
    const councilId = String(req.params.id ?? '').trim();
    const revisionParam = String(req.params.revision ?? '').trim();
    const session = getSession(councilId);
    if (!session) {
      res.status(404).json({ error: 'Council session not found.' });
      return;
    }
    const parsed = LabelRevisionSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      res.status(400).json({
        error: 'Invalid label payload. A non-empty label is required.',
        issues: parsed.error.issues,
      });
      return;
    }
    try {
      const snapshot = labelRevisionSnapshot(councilId, revisionParam, parsed.data.label);
      if (!snapshot) {
        res.status(404).json({ error: `Revision "${revisionParam}" not found.` });
        return;
      }
      res.json({ snapshot });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to rename revision snapshot.',
      });
    }
  });

  return router;
}
