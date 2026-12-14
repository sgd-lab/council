import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  clearTabFocusCitation,
  ensurePdfTabFocus,
  getActiveTabFocusCitation,
  removeTabFocusCitation,
  removeTabFocusCitations,
  setTabFocusCitation,
  type PdfTabFocusMap,
} from './pdfTabState';

describe('pdfTabState', () => {
  it('isolates focus citations across multiple open PDF tabs', () => {
    let state: PdfTabFocusMap = {};

    state = setTabFocusCitation(state, 'pdf:doc-a', {
      docId: 'doc-a',
      page: 5,
      text: 'Passage A',
      title: 'Paper A',
    });
    state = setTabFocusCitation(state, 'pdf:doc-b', {
      docId: 'doc-b',
      page: 12,
      text: 'Passage B',
      title: 'Paper B',
    });

    const activeA = getActiveTabFocusCitation(state, {
      id: 'pdf:doc-a',
      kind: 'pdf',
      title: 'Paper A',
      docId: 'doc-a',
    });
    const activeB = getActiveTabFocusCitation(state, {
      id: 'pdf:doc-b',
      kind: 'pdf',
      title: 'Paper B',
      docId: 'doc-b',
    });

    assert.equal(activeA?.docId, 'doc-a');
    assert.equal(activeA?.page, 5);
    assert.equal(activeA?.text, 'Passage A');
    assert.equal(activeB?.docId, 'doc-b');
    assert.equal(activeB?.page, 12);
    assert.equal(activeB?.text, 'Passage B');
  });

  it('preserves existing page and highlight when ensurePdfTabFocus runs on tab switch', () => {
    let state: PdfTabFocusMap = {};
    state = setTabFocusCitation(state, 'pdf:doc-a', {
      docId: 'doc-a',
      page: 7,
      text: 'Key finding',
      title: 'Paper A',
    });

    const next = ensurePdfTabFocus(state, {
      id: 'pdf:doc-a',
      kind: 'pdf',
      title: 'Paper A',
      docId: 'doc-a',
    });

    assert.equal(next, state);
    assert.equal(next['pdf:doc-a']?.page, 7);
    assert.equal(next['pdf:doc-a']?.text, 'Key finding');
  });

  it('clears and removes tab entries without affecting sibling PDF tabs', () => {
    let state: PdfTabFocusMap = {};
    state = setTabFocusCitation(state, 'pdf:doc-a', { docId: 'doc-a', page: 2 });
    state = setTabFocusCitation(state, 'pdf:doc-b', { docId: 'doc-b', page: 4 });
    state = setTabFocusCitation(state, 'pdf:doc-c', { docId: 'doc-c', page: 6 });

    state = clearTabFocusCitation(state, 'pdf:doc-a');
    assert.equal(state['pdf:doc-a'], null);
    assert.equal(state['pdf:doc-b']?.page, 4);

    state = removeTabFocusCitation(state, 'pdf:doc-a');
    assert.equal('pdf:doc-a' in state, false);

    state = removeTabFocusCitations(state, ['pdf:doc-b', 'pdf:doc-c']);
    assert.deepEqual(state, {});
  });

  it('returns fallback focus for unmapped pdf tabs and null for library tab', () => {
    const empty: PdfTabFocusMap = {};
    const pdfFallback = getActiveTabFocusCitation(empty, {
      id: 'pdf:doc-x',
      kind: 'pdf',
      title: 'Paper X',
      docId: 'doc-x',
    });
    const libraryFocus = getActiveTabFocusCitation(empty, {
      id: 'library',
      kind: 'library',
      title: 'Library',
    });

    assert.deepEqual(pdfFallback, { docId: 'doc-x', title: 'Paper X' });
    assert.equal(libraryFocus, null);
  });
});
