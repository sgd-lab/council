export const MANUSCRIPT_AUTOSAVE_DEBOUNCE_MS = 500;
const MANUSCRIPT_AUTOSAVE_KEY_PREFIX = 'council.manuscript.draft.v1:';

export interface AutosaveStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface ManuscriptAutosaveRecord {
  sessionId: string;
  markdown: string;
  baseRevision: number;
  savedAt: number;
}

export interface RestoredManuscriptResult {
  markdown: string;
  restored: boolean;
  savedAt: number | null;
}

export interface DebouncedAutosaveController {
  schedule: (record: ManuscriptAutosaveRecord) => void;
  flush: () => boolean;
  cancel: () => void;
  hasPending: () => boolean;
}

function getDefaultStorage(): AutosaveStorageLike | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function normalizeManuscriptForCompare(markdown: string): string {
  return markdown.replace(/\r\n/g, '\n').replace(/[ \t]+$/gm, '').trim();
}

export function getManuscriptDraftKey(sessionId: string): string {
  return `${MANUSCRIPT_AUTOSAVE_KEY_PREFIX}${sessionId}`;
}

export function loadManuscriptDraft(
  sessionId: string,
  storage: AutosaveStorageLike | null = getDefaultStorage(),
): ManuscriptAutosaveRecord | null {
  if (!sessionId || !storage) return null;
  try {
    const raw = storage.getItem(getManuscriptDraftKey(sessionId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ManuscriptAutosaveRecord>;
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      parsed.sessionId !== sessionId ||
      typeof parsed.markdown !== 'string' ||
      typeof parsed.baseRevision !== 'number' ||
      typeof parsed.savedAt !== 'number'
    ) {
      return null;
    }
    return {
      sessionId: parsed.sessionId,
      markdown: parsed.markdown,
      baseRevision: parsed.baseRevision,
      savedAt: parsed.savedAt,
    };
  } catch {
    return null;
  }
}

export function saveManuscriptDraft(
  record: ManuscriptAutosaveRecord,
  storage: AutosaveStorageLike | null = getDefaultStorage(),
): boolean {
  if (!record.sessionId || !storage) return false;
  try {
    storage.setItem(getManuscriptDraftKey(record.sessionId), JSON.stringify(record));
    return true;
  } catch {
    return false;
  }
}

export function clearManuscriptDraft(
  sessionId: string,
  storage: AutosaveStorageLike | null = getDefaultStorage(),
): void {
  if (!sessionId || !storage) return;
  try {
    storage.removeItem(getManuscriptDraftKey(sessionId));
  } catch {
  }
}

export function resolveRestoredManuscriptDraft(
  sessionId: string,
  serverMarkdown: string,
  storage: AutosaveStorageLike | null = getDefaultStorage(),
): RestoredManuscriptResult {
  const saved = loadManuscriptDraft(sessionId, storage);
  if (!saved) {
    return { markdown: serverMarkdown, restored: false, savedAt: null };
  }
  if (
    normalizeManuscriptForCompare(saved.markdown) ===
    normalizeManuscriptForCompare(serverMarkdown)
  ) {
    clearManuscriptDraft(sessionId, storage);
    return { markdown: serverMarkdown, restored: false, savedAt: null };
  }
  return {
    markdown: saved.markdown,
    restored: true,
    savedAt: saved.savedAt,
  };
}

export function createDebouncedManuscriptAutosave(options?: {
  delayMs?: number;
  storage?: AutosaveStorageLike | null;
  onSaved?: (record: ManuscriptAutosaveRecord) => void;
}): DebouncedAutosaveController {
  const delayMs = options?.delayMs ?? MANUSCRIPT_AUTOSAVE_DEBOUNCE_MS;
  const resolveStorage = () =>
    options && 'storage' in options ? (options.storage ?? null) : getDefaultStorage();

  let timer: ReturnType<typeof setTimeout> | null = null;
  let pendingRecord: ManuscriptAutosaveRecord | null = null;

  const persistPending = (): boolean => {
    if (!pendingRecord) return false;
    const recordToSave = pendingRecord;
    pendingRecord = null;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    const ok = saveManuscriptDraft(recordToSave, resolveStorage());
    if (ok) {
      options?.onSaved?.(recordToSave);
    }
    return ok;
  };

  return {
    schedule(record: ManuscriptAutosaveRecord) {
      pendingRecord = record;
      if (timer !== null) {
        clearTimeout(timer);
      }
      timer = setTimeout(() => {
        timer = null;
        persistPending();
      }, delayMs);
    },
    flush() {
      return persistPending();
    },
    cancel() {
      pendingRecord = null;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    },
    hasPending() {
      return pendingRecord !== null;
    },
  };
}
