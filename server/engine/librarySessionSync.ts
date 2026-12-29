import { listCouncilSummaries, loadCouncilSession, saveCouncilSession } from '../workspaceStore';
import type { LibraryDocumentFull } from '../libraryDb';

export interface SessionSyncSummary {
  updatedSessionIds: string[];
  updatedEvidenceCount: number;
}

/**
 * Propagates updated bibliographic details from a Library document into linked
 * Council sessions' evidence records so live bibliographies immediately reflect
 * corrected titles, authors, publication years, venues, and DOIs.
 */
export function propagateLibraryMetadataToSessions(
  doc: LibraryDocumentFull,
  opts?: {
    getLiveSession?: (councilId: string) => import('../../src/council/types').CouncilSession | null;
    onSessionMutated?: (session: import('../../src/council/types').CouncilSession) => void;
  },
): SessionSyncSummary {
  const candidateIds = new Set<string>(doc.linkedCouncilIds ?? []);
  try {
    for (const summary of listCouncilSummaries()) {
      candidateIds.add(summary.id);
    }
  } catch {
    // Ignore if workspace store is uninitialized in isolated tests
  }

  const updatedSessionIds: string[] = [];
  let updatedEvidenceCount = 0;

  for (const councilId of candidateIds) {
    const session = opts?.getLiveSession?.(councilId) ?? loadCouncilSession(councilId);
    if (!session || !Array.isArray(session.evidence) || session.evidence.length === 0) continue;

    let changed = false;
    const nextEvidence = session.evidence.map((ev) => {
      if (ev.vaultDocId !== doc.id) return ev;
      const nextAuthors = doc.authors && doc.authors.length > 0 ? [...doc.authors] : undefined;
      const nextPublishedDate = doc.year ? String(doc.year) : ev.publishedDate;
      const nextUrl = doc.sourceUrl || (doc.doi ? `https://doi.org/${doc.doi}` : ev.url);
      const nextVenue = doc.venue || undefined;
      const nextDoi = doc.doi || undefined;

      const isDiff =
        ev.title !== doc.title ||
        JSON.stringify(ev.authors ?? []) !== JSON.stringify(nextAuthors ?? []) ||
        (ev.publishedDate ?? '') !== (nextPublishedDate ?? '') ||
        (ev.venue ?? '') !== (nextVenue ?? '') ||
        (ev.doi ?? '') !== (nextDoi ?? '') ||
        ev.url !== nextUrl;

      if (!isDiff) return ev;
      changed = true;
      updatedEvidenceCount += 1;
      return {
        ...ev,
        title: doc.title,
        authors: nextAuthors,
        publishedDate: nextPublishedDate,
        venue: nextVenue,
        doi: nextDoi,
        url: nextUrl,
      };
    });

    if (changed) {
      session.evidence = nextEvidence;
      session.updatedAt = new Date().toISOString();
      saveCouncilSession(session);
      opts?.onSessionMutated?.(session);
      updatedSessionIds.push(councilId);
    }
  }

  return { updatedSessionIds, updatedEvidenceCount };
}

/**
 * Remaps any session evidence records referencing merged duplicate library IDs
 * to the surviving canonical primary document ID and refreshes their bibliographic fields.
 */
export function remapMergedVaultDocInSessions(
  primaryDoc: LibraryDocumentFull,
  removedDocIds: readonly string[],
  opts?: {
    getLiveSession?: (councilId: string) => import('../../src/council/types').CouncilSession | null;
    onSessionMutated?: (session: import('../../src/council/types').CouncilSession) => void;
  },
): SessionSyncSummary {
  if (removedDocIds.length === 0) {
    return { updatedSessionIds: [], updatedEvidenceCount: 0 };
  }
  const removedSet = new Set(removedDocIds);
  const candidateIds = new Set<string>(primaryDoc.linkedCouncilIds ?? []);
  try {
    for (const summary of listCouncilSummaries()) {
      candidateIds.add(summary.id);
    }
  } catch {
    // Ignore in isolated tests
  }

  const updatedSessionIds: string[] = [];
  let updatedEvidenceCount = 0;

  for (const councilId of candidateIds) {
    const session = opts?.getLiveSession?.(councilId) ?? loadCouncilSession(councilId);
    if (!session || !Array.isArray(session.evidence) || session.evidence.length === 0) continue;

    let changed = false;
    const nextEvidence = session.evidence.map((ev) => {
      if (!ev.vaultDocId || (!removedSet.has(ev.vaultDocId) && ev.vaultDocId !== primaryDoc.id)) {
        return ev;
      }
      changed = true;
      updatedEvidenceCount += 1;
      return {
        ...ev,
        vaultDocId: primaryDoc.id,
        title: primaryDoc.title,
        authors: primaryDoc.authors.length > 0 ? [...primaryDoc.authors] : ev.authors,
        publishedDate: primaryDoc.year ? String(primaryDoc.year) : ev.publishedDate,
        venue: primaryDoc.venue || ev.venue,
        doi: primaryDoc.doi || ev.doi,
        url: primaryDoc.sourceUrl || (primaryDoc.doi ? `https://doi.org/${primaryDoc.doi}` : ev.url),
      };
    });

    if (changed) {
      session.evidence = nextEvidence;
      session.updatedAt = new Date().toISOString();
      saveCouncilSession(session);
      opts?.onSessionMutated?.(session);
      updatedSessionIds.push(councilId);
    }
  }

  return { updatedSessionIds, updatedEvidenceCount };
}
