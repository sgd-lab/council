import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  clearManuscriptDraft,
  createDebouncedManuscriptAutosave,
  getManuscriptDraftKey,
  loadManuscriptDraft,
  resolveRestoredManuscriptDraft,
  saveManuscriptDraft,
  type AutosaveStorageLike,
  type ManuscriptAutosaveRecord,
} from './manuscriptAutosave';

function createMemoryStorage(): AutosaveStorageLike & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
    removeItem(key: string) {
      store.delete(key);
    },
  };
}

describe('manuscriptAutosave', () => {
  it('saves, loads, and clears drafts keyed by sessionId', () => {
    const storage = createMemoryStorage();
    const record: ManuscriptAutosaveRecord = {
      sessionId: 'sess-1',
      markdown: '# Draft\nUnsaved edits with exact text.',
      baseRevision: 3,
      savedAt: 1700000000000,
    };

    assert.equal(saveManuscriptDraft(record, storage), true);
    assert.ok(storage.store.has(getManuscriptDraftKey('sess-1')));
    assert.deepEqual(loadManuscriptDraft('sess-1', storage), record);
    assert.equal(loadManuscriptDraft('sess-2', storage), null);

    clearManuscriptDraft('sess-1', storage);
    assert.equal(loadManuscriptDraft('sess-1', storage), null);
  });

  it('restores unsaved local draft on reload with zero character loss', () => {
    const storage = createMemoryStorage();
    const serverMarkdown = '# Title\nInitial paragraph.';
    const editedMarkdown = '# Title\nInitial paragraph.\nAdded mid-edit sentence.';

    saveManuscriptDraft(
      {
        sessionId: 'sess-reload',
        markdown: editedMarkdown,
        baseRevision: 2,
        savedAt: 1700000001234,
      },
      storage,
    );

    const recovered = resolveRestoredManuscriptDraft('sess-reload', serverMarkdown, storage);
    assert.equal(recovered.restored, true);
    assert.equal(recovered.markdown, editedMarkdown);
    assert.equal(recovered.savedAt, 1700000001234);
  });

  it('clears redundant draft when server markdown already matches', () => {
    const storage = createMemoryStorage();
    const serverMarkdown = '# Title\nSame content.';

    saveManuscriptDraft(
      {
        sessionId: 'sess-same',
        markdown: '# Title\nSame content.   ',
        baseRevision: 4,
        savedAt: 1700000002000,
      },
      storage,
    );

    const recovered = resolveRestoredManuscriptDraft('sess-same', serverMarkdown, storage);
    assert.equal(recovered.restored, false);
    assert.equal(recovered.markdown, serverMarkdown);
    assert.equal(loadManuscriptDraft('sess-same', storage), null);
  });

  it('debounces rapid edits and persists only the latest draft after delay', async () => {
    const storage = createMemoryStorage();
    const savedEvents: ManuscriptAutosaveRecord[] = [];
    const controller = createDebouncedManuscriptAutosave({
      delayMs: 40,
      storage,
      onSaved: (record) => savedEvents.push(record),
    });

    controller.schedule({
      sessionId: 'sess-debounce',
      markdown: 'v1',
      baseRevision: 1,
      savedAt: 1,
    });
    controller.schedule({
      sessionId: 'sess-debounce',
      markdown: 'v1 + v2',
      baseRevision: 1,
      savedAt: 2,
    });

    assert.equal(controller.hasPending(), true);
    assert.equal(loadManuscriptDraft('sess-debounce', storage), null);

    await new Promise((resolve) => setTimeout(resolve, 70));

    assert.equal(controller.hasPending(), false);
    assert.equal(savedEvents.length, 1);
    assert.equal(loadManuscriptDraft('sess-debounce', storage)?.markdown, 'v1 + v2');
  });

  it('flushes pending draft immediately on reload/unmount before debounce expires', () => {
    const storage = createMemoryStorage();
    const controller = createDebouncedManuscriptAutosave({
      delayMs: 500,
      storage,
    });

    controller.schedule({
      sessionId: 'sess-flush',
      markdown: 'typed right before refresh',
      baseRevision: 5,
      savedAt: 100,
    });

    assert.equal(controller.flush(), true);
    assert.equal(controller.hasPending(), false);
    assert.equal(
      loadManuscriptDraft('sess-flush', storage)?.markdown,
      'typed right before refresh',
    );
  });

  it('ignores corrupted storage JSON gracefully', () => {
    const storage = createMemoryStorage();
    storage.setItem(getManuscriptDraftKey('sess-bad'), '{not valid json');
    assert.equal(loadManuscriptDraft('sess-bad', storage), null);
  });
});
