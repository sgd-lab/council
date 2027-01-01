import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CouncilSession } from '../../council/types';
import {
  clearManuscriptDraft,
  createDebouncedManuscriptAutosave,
  MANUSCRIPT_AUTOSAVE_DEBOUNCE_MS,
  normalizeManuscriptForCompare,
  resolveRestoredManuscriptDraft,
  type DebouncedAutosaveController,
} from '../../council/manuscriptAutosave';
import {
  applyManuscriptPatch,
  buildManuscriptPatchProposal,
  insertContentIntoManuscript,
  type ChatManuscriptActionPayload,
} from '../../council/manuscriptPatch';
import {
  mergeManuscriptWithReferences,
  splitManuscriptReferences,
} from '../../council/referenceVisibility';
import type { InlineDiffProposal } from '../InlineDiffBanner';
import type {
  AutosaveStatus,
  PendingChatPatch,
  PendingRemoteUpdate,
  ReportSurfaceMode,
} from './studioTypes';
import {
  countWordsFast,
  recordExternalWritingOriginEvent,
} from '../editor/WritingRecordExtension';

const SHOW_REFERENCES_STORAGE_KEY = 'council.studio.showReferences';

function readInitialShowReferences(): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return true;
    return window.localStorage.getItem(SHOW_REFERENCES_STORAGE_KEY) !== 'false';
  } catch {
    return true;
  }
}

interface UseStudioDraftStateParams {
  session: CouncilSession;
  onSaveReport: (markdown: string, title?: string) => Promise<void>;
  setSurfaceMode: (mode: ReportSurfaceMode) => void;
  showToast: (message: string, durationMs?: number) => void;
  onResetSessionSelection: () => void;
  pendingChatAction?: ChatManuscriptActionPayload | null;
  onConsumePendingChatAction?: () => void;
}

export function useStudioDraftState({
  session,
  onSaveReport,
  setSurfaceMode,
  showToast,
  onResetSessionSelection,
  pendingChatAction,
  onConsumePendingChatAction,
}: UseStudioDraftStateParams) {
  const initialRecovery = useMemo(
    () => resolveRestoredManuscriptDraft(session.id, session.report.markdown),
    [],
  );
  const [draftMarkdown, setDraftMarkdown] = useState(initialRecovery.markdown);
  const [baseMarkdown, setBaseMarkdown] = useState(session.report.markdown);
  const [syncedRevision, setSyncedRevision] = useState(session.report.revision);
  const [autosaveStatus, setAutosaveStatus] = useState<AutosaveStatus>(
    initialRecovery.restored ? 'restored' : 'idle',
  );
  const [pendingChatPatch, setPendingChatPatch] = useState<PendingChatPatch | null>(null);
  const [pendingRemoteUpdate, setPendingRemoteUpdate] = useState<PendingRemoteUpdate | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedToast, setSavedToast] = useState(false);
  const [showReferences, setShowReferencesState] = useState<boolean>(readInitialShowReferences);

  const autosaveControllerRef = useRef<DebouncedAutosaveController | null>(null);
  const lastConsumedActionIdRef = useRef<string | null>(null);
  const savedToastTimerRef = useRef<number | null>(null);
  const draftOwnerSessionIdRef = useRef<string>(session.id);

  useEffect(() => {
    return () => {
      if (savedToastTimerRef.current !== null) window.clearTimeout(savedToastTimerRef.current);
    };
  }, []);
  const lastSyncedSessionRef = useRef<string>(session.id);
  const lastSyncedRevisionRef = useRef<number>(session.report.revision);
  const draftMarkdownRef = useRef<string>(draftMarkdown);
  const baseMarkdownRef = useRef<string>(baseMarkdown);
  const showReferencesRef = useRef<boolean>(showReferences);
  const savingRef = useRef<boolean>(saving);
  const sessionIdRef = useRef<string>(session.id);
  const pendingChatPatchRef = useRef<PendingChatPatch | null>(pendingChatPatch);
  const pendingRemoteUpdateRef = useRef<PendingRemoteUpdate | null>(pendingRemoteUpdate);
  const onSaveReportRef = useRef(onSaveReport);
  const setSurfaceModeRef = useRef(setSurfaceMode);
  const showToastRef = useRef(showToast);
  draftMarkdownRef.current = draftMarkdown;
  baseMarkdownRef.current = baseMarkdown;
  showReferencesRef.current = showReferences;
  savingRef.current = saving;
  sessionIdRef.current = session.id;
  pendingChatPatchRef.current = pendingChatPatch;
  pendingRemoteUpdateRef.current = pendingRemoteUpdate;
  onSaveReportRef.current = onSaveReport;
  setSurfaceModeRef.current = setSurfaceMode;
  showToastRef.current = showToast;

  const setShowReferences = useCallback((next: boolean) => {
    setShowReferencesState(next);
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(SHOW_REFERENCES_STORAGE_KEY, next ? 'true' : 'false');
      }
    } catch {}
  }, []);

  const toggleReferences = useCallback(() => {
    setShowReferences(!showReferencesRef.current);
  }, [setShowReferences]);

  const manuscriptSplit = useMemo(
    () => splitManuscriptReferences(draftMarkdown),
    [draftMarkdown],
  );

  const visibleMarkdown = showReferences ? draftMarkdown : manuscriptSplit.bodyMarkdown;

  const handleChangeVisibleMarkdown = useCallback((nextVisibleMarkdown: string) => {
    if (showReferencesRef.current) {
      draftMarkdownRef.current = nextVisibleMarkdown;
      setDraftMarkdown(nextVisibleMarkdown);
      return;
    }
    const currentSplit = splitManuscriptReferences(draftMarkdownRef.current);
    const merged = mergeManuscriptWithReferences(nextVisibleMarkdown, currentSplit.referencesMarkdown);
    draftMarkdownRef.current = merged;
    setDraftMarkdown(merged);
  }, []);

  useEffect(() => {
    const controller = createDebouncedManuscriptAutosave({
      delayMs: MANUSCRIPT_AUTOSAVE_DEBOUNCE_MS,
      onSaved: () => {
        setAutosaveStatus('saved');
      },
    });
    autosaveControllerRef.current = controller;
    const handleBeforeUnload = () => {
      controller.flush();
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      controller.flush();
      autosaveControllerRef.current = null;
    };
  }, []);

  useEffect(() => {
    const isNewSession = lastSyncedSessionRef.current !== session.id;
    const isNewRevision = lastSyncedRevisionRef.current !== session.report.revision;

    if (isNewSession) {
      autosaveControllerRef.current?.flush();
      lastSyncedSessionRef.current = session.id;
      lastSyncedRevisionRef.current = session.report.revision;
      draftOwnerSessionIdRef.current = session.id;
      const recovered = resolveRestoredManuscriptDraft(session.id, session.report.markdown);
      setDraftMarkdown(recovered.markdown);
      setBaseMarkdown(session.report.markdown);
      setSyncedRevision(session.report.revision);
      setAutosaveStatus(recovered.restored ? 'restored' : 'idle');
      savingRef.current = false;
      setSaving(false);
      setPendingChatPatch(null);
      setPendingRemoteUpdate(null);
      onResetSessionSelection();
      return;
    }

    if (isNewRevision) {
      lastSyncedRevisionRef.current = session.report.revision;
      const incomingNormalized = normalizeManuscriptForCompare(session.report.markdown);
      const draftNormalized = normalizeManuscriptForCompare(draftMarkdownRef.current);
      const baseNormalized = normalizeManuscriptForCompare(baseMarkdownRef.current);
      const currentlyDirty = draftNormalized !== baseNormalized;

      if (!currentlyDirty || incomingNormalized === draftNormalized) {
        setDraftMarkdown(session.report.markdown);
        setBaseMarkdown(session.report.markdown);
        setSyncedRevision(session.report.revision);
        setPendingRemoteUpdate(null);
        autosaveControllerRef.current?.cancel();
        clearManuscriptDraft(session.id);
        setAutosaveStatus('idle');
      } else {
        setPendingRemoteUpdate({
          markdown: session.report.markdown,
          revision: session.report.revision,
        });
      }
    }
  }, [session.id, session.report.markdown, session.report.revision]);

  const normalizedBase = useMemo(() => normalizeManuscriptForCompare(baseMarkdown), [baseMarkdown]);
  const isDirty = useMemo(
    () => normalizeManuscriptForCompare(draftMarkdown) !== normalizedBase,
    [draftMarkdown, normalizedBase],
  );

  useEffect(() => {
    const controller = autosaveControllerRef.current;
    if (!controller) return;
    // Guard against mid-transition renders before Effect 1 finishes switching session drafts
    if (draftOwnerSessionIdRef.current !== session.id) return;
    if (!isDirty) {
      controller.cancel();
      clearManuscriptDraft(session.id);
      setAutosaveStatus((prev) => (prev === 'restored' ? 'restored' : 'idle'));
      return;
    }
    setAutosaveStatus((prev) => (prev === 'restored' ? 'restored' : 'saving'));
    controller.schedule({
      sessionId: session.id,
      markdown: draftMarkdown,
      baseRevision: syncedRevision,
      savedAt: Date.now(),
    });
  }, [session.id, draftMarkdown, isDirty, syncedRevision]);

  useEffect(() => {
    if (!pendingChatAction) return;
    if (lastConsumedActionIdRef.current === pendingChatAction.id) return;
    lastConsumedActionIdRef.current = pendingChatAction.id;

    if (pendingChatAction.mode === 'insert') {
      const insertedWords = countWordsFast(pendingChatAction.content);
      setDraftMarkdown((prev) =>
        insertContentIntoManuscript(
          prev,
          pendingChatAction.content,
          pendingChatAction.sectionHeading,
        ),
      );
      const isLibraryQuoteInsert =
        typeof pendingChatAction.title === 'string' &&
        /^(Quote|Citation) from /i.test(pendingChatAction.title);
      if (insertedWords > 0 && !isLibraryQuoteInsert) {
        recordExternalWritingOriginEvent({
          sessionId: sessionIdRef.current,
          origin: 'ai_drafted',
          wordsAdded: insertedWords,
          charsAdded: pendingChatAction.content.length,
          sectionHeading: pendingChatAction.sectionHeading ?? '',
          promptSummary: 'Chat insert into manuscript',
        });
      }
      setSurfaceModeRef.current('document');
      if (!isLibraryQuoteInsert) {
        showToastRef.current('Inserted response into active manuscript draft.', 3000);
      }
    } else {
      const patch = buildManuscriptPatchProposal(draftMarkdownRef.current, pendingChatAction);
      setPendingChatPatch({
        source: 'copilot',
        title: pendingChatAction.title || 'Proposed Patch from Council Chat',
        subtitle: pendingChatAction.sectionHeading
          ? `Section: ${pendingChatAction.sectionHeading}`
          : patch.strategy === 'replace'
            ? 'Replacing quoted manuscript passage'
            : 'Appending proposed content to manuscript',
        originalText: patch.originalText,
        proposedText: patch.proposedText,
        rationale:
          'Review the tracked word-level diff before applying this chat response to the manuscript.',
        sectionHeading: pendingChatAction.sectionHeading,
      });
      setSurfaceModeRef.current('document');
    }
    onConsumePendingChatAction?.();
  }, [pendingChatAction, onConsumePendingChatAction]);

  const clearLocalAutosave = useCallback((targetSessionId?: string) => {
    const sid = targetSessionId ?? sessionIdRef.current;
    autosaveControllerRef.current?.cancel();
    clearManuscriptDraft(sid);
    if (draftOwnerSessionIdRef.current === sid) {
      setAutosaveStatus('idle');
    }
  }, []);

  const activeSavePromiseRef = useRef<Promise<void> | null>(null);

  const ensureSavedBeforeAction = useCallback(async () => {
    if (activeSavePromiseRef.current) {
      try {
        await activeSavePromiseRef.current;
      } catch {
        // Previous save error was already surfaced; re-evaluate current dirtiness below.
      }
    }
    const markdownToSave = draftMarkdownRef.current;
    const dirtyNow =
      normalizeManuscriptForCompare(markdownToSave) !==
      normalizeManuscriptForCompare(baseMarkdownRef.current);
    if (!dirtyNow) return;
    const targetSessionId = sessionIdRef.current;
    savingRef.current = true;
    setSaving(true);
    const saveOp = (async () => {
      try {
        await onSaveReportRef.current(markdownToSave);
        if (draftOwnerSessionIdRef.current !== targetSessionId) return;
        baseMarkdownRef.current = markdownToSave;
        setBaseMarkdown(markdownToSave);
        if (draftMarkdownRef.current === markdownToSave) {
          clearManuscriptDraft(targetSessionId);
          setPendingRemoteUpdate(null);
          clearLocalAutosave(targetSessionId);
        }
      } finally {
        if (draftOwnerSessionIdRef.current === targetSessionId) {
          savingRef.current = false;
          setSaving(false);
        }
      }
    })();
    activeSavePromiseRef.current = saveOp;
    try {
      await saveOp;
    } finally {
      if (activeSavePromiseRef.current === saveOp) {
        activeSavePromiseRef.current = null;
      }
    }
  }, [clearLocalAutosave]);

  const handleSave = useCallback(async () => {
    const markdownToSave = draftMarkdownRef.current;
    const dirtyNow =
      normalizeManuscriptForCompare(markdownToSave) !==
      normalizeManuscriptForCompare(baseMarkdownRef.current);
    if (savingRef.current || !dirtyNow) return;
    const targetSessionId = sessionIdRef.current;
    savingRef.current = true;
    setSaving(true);
    const saveOp = (async () => {
      try {
        await onSaveReportRef.current(markdownToSave);
        if (draftOwnerSessionIdRef.current !== targetSessionId) return;
        baseMarkdownRef.current = markdownToSave;
        setBaseMarkdown(markdownToSave);
        if (draftMarkdownRef.current === markdownToSave) {
          clearManuscriptDraft(targetSessionId);
          setPendingRemoteUpdate(null);
          clearLocalAutosave(targetSessionId);
        }
        setSavedToast(true);
        if (savedToastTimerRef.current !== null) window.clearTimeout(savedToastTimerRef.current);
        savedToastTimerRef.current = window.setTimeout(() => {
          setSavedToast(false);
          savedToastTimerRef.current = null;
        }, 2200);
      } catch (err) {
        if (draftOwnerSessionIdRef.current !== targetSessionId) return;
        const msg = err instanceof Error ? err.message : 'Unable to save report changes.';
        showToastRef.current(`Save failed: ${msg}`, 4000);
      } finally {
        if (draftOwnerSessionIdRef.current === targetSessionId) {
          savingRef.current = false;
          setSaving(false);
        }
      }
    })();
    activeSavePromiseRef.current = saveOp;
    try {
      await saveOp;
    } finally {
      if (activeSavePromiseRef.current === saveOp) {
        activeSavePromiseRef.current = null;
      }
    }
  }, [clearLocalAutosave]);

  const handleRevertDraft = useCallback(() => {
    draftMarkdownRef.current = baseMarkdownRef.current;
    setDraftMarkdown(baseMarkdownRef.current);
    setPendingRemoteUpdate(null);
    clearLocalAutosave();
  }, [clearLocalAutosave]);

  const handleApplyRemoteUpdate = useCallback(() => {
    const remote = pendingRemoteUpdateRef.current;
    if (!remote) return;
    draftMarkdownRef.current = remote.markdown;
    baseMarkdownRef.current = remote.markdown;
    setDraftMarkdown(remote.markdown);
    setBaseMarkdown(remote.markdown);
    setSyncedRevision(remote.revision);
    setPendingRemoteUpdate(null);
    clearLocalAutosave();
  }, [clearLocalAutosave]);

  const handleKeepMyDraft = useCallback(() => {
    setPendingRemoteUpdate(null);
  }, []);

  const handleAcceptChatPatch = useCallback((proposal: InlineDiffProposal) => {
    const sectionHeading = pendingChatPatchRef.current?.sectionHeading;
    const next = applyManuscriptPatch(
      draftMarkdownRef.current,
      proposal.originalText,
      proposal.proposedText,
      sectionHeading,
    );
    draftMarkdownRef.current = next;
    setDraftMarkdown(next);
    const addedWords = countWordsFast(proposal.proposedText);
    const deletedWords = countWordsFast(proposal.originalText);
    if (addedWords > 0 || deletedWords > 0) {
      recordExternalWritingOriginEvent({
        sessionId: sessionIdRef.current,
        origin: 'ai_edited',
        wordsAdded: addedWords,
        wordsDeleted: deletedWords,
        charsAdded: proposal.proposedText.length,
        sectionHeading: sectionHeading ?? '',
        promptSummary: proposal.title || 'Chat manuscript patch',
      });
    }
    setPendingChatPatch(null);
    showToastRef.current('Applied chat patch to active manuscript draft.', 3000);
  }, []);

  const handleApplyStormPatch = useCallback((originalText: string, proposedText: string) => {
    const prev = draftMarkdownRef.current;
    const trimmedOrig = originalText.trim();
    const next =
      trimmedOrig && prev.includes(trimmedOrig)
        ? prev.replace(trimmedOrig, () => proposedText.trim())
        : `${prev.trimEnd()}\n\n${proposedText.trim()}\n`;
    draftMarkdownRef.current = next;
    setDraftMarkdown(next);
    const addedWords = countWordsFast(proposedText);
    const deletedWords = countWordsFast(originalText);
    if (addedWords > 0 || deletedWords > 0) {
      recordExternalWritingOriginEvent({
        sessionId: sessionIdRef.current,
        origin: 'ai_edited',
        wordsAdded: addedWords,
        wordsDeleted: deletedWords,
        charsAdded: proposedText.length,
        promptSummary: 'Peer-review manuscript patch',
      });
    }
    setSurfaceModeRef.current('document');
  }, []);

  const handleInsertTableIntoManuscript = useCallback((markdownTable: string) => {
    const next = `${draftMarkdownRef.current.trimEnd()}\n${markdownTable}`;
    draftMarkdownRef.current = next;
    setDraftMarkdown(next);
    setSurfaceModeRef.current('document');
    showToastRef.current('Inserted Extraction Matrix table into active manuscript draft.', 3000);
  }, []);

  const handleRestoreSnapshot = useCallback((nextSession: CouncilSession, markdown: string) => {
    draftMarkdownRef.current = markdown;
    baseMarkdownRef.current = markdown;
    setDraftMarkdown(markdown);
    setBaseMarkdown(markdown);
    setSyncedRevision(nextSession.report.revision);
    setPendingRemoteUpdate(null);
    clearLocalAutosave();
  }, [clearLocalAutosave]);

  return {
    draftMarkdown,
    setDraftMarkdown,
    showReferences,
    setShowReferences,
    toggleReferences,
    manuscriptSplit,
    visibleMarkdown,
    handleChangeVisibleMarkdown,
    syncedRevision,
    autosaveStatus,
    isDirty,
    saving,
    savedToast,
    pendingChatPatch,
    setPendingChatPatch,
    pendingRemoteUpdate,
    handleSave,
    handleRevertDraft,
    handleApplyRemoteUpdate,
    handleKeepMyDraft,
    handleAcceptChatPatch,
    handleApplyStormPatch,
    handleInsertTableIntoManuscript,
    handleRestoreSnapshot,
    ensureSavedBeforeAction,
  };
}
