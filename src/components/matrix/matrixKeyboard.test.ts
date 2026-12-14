import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isEditableEventTarget,
  reduceMatrixKeyboardAction,
  resolveMatrixKeyboardEvent,
} from './matrixKeyboard';

test('resolveMatrixKeyboardEvent maps I, E, M, ArrowUp, ArrowDown, Home, End', () => {
  assert.deepEqual(resolveMatrixKeyboardEvent({ key: 'i' }), { type: 'triage', decision: 'include' });
  assert.deepEqual(resolveMatrixKeyboardEvent({ key: 'I' }), { type: 'triage', decision: 'include' });
  assert.deepEqual(resolveMatrixKeyboardEvent({ key: 'e' }), { type: 'triage', decision: 'exclude' });
  assert.deepEqual(resolveMatrixKeyboardEvent({ key: 'E' }), { type: 'triage', decision: 'exclude' });
  assert.deepEqual(resolveMatrixKeyboardEvent({ key: 'm' }), { type: 'triage', decision: 'maybe' });
  assert.deepEqual(resolveMatrixKeyboardEvent({ key: 'M' }), { type: 'triage', decision: 'maybe' });
  assert.deepEqual(resolveMatrixKeyboardEvent({ key: 'ArrowDown' }), { type: 'move_down' });
  assert.deepEqual(resolveMatrixKeyboardEvent({ key: 'ArrowUp' }), { type: 'move_up' });
  assert.deepEqual(resolveMatrixKeyboardEvent({ key: 'Home' }), { type: 'move_first' });
  assert.deepEqual(resolveMatrixKeyboardEvent({ key: 'End' }), { type: 'move_last' });
});

test('resolveMatrixKeyboardEvent ignores editable targets, modifiers, and disabled state', () => {
  assert.equal(isEditableEventTarget({ tagName: 'INPUT' }), true);
  assert.equal(isEditableEventTarget({ tagName: 'TEXTAREA' }), true);
  assert.equal(isEditableEventTarget({ tagName: 'DIV', isContentEditable: true }), true);
  assert.equal(isEditableEventTarget({ tagName: 'BUTTON' }), false);

  assert.equal(resolveMatrixKeyboardEvent({ key: 'i', target: { tagName: 'INPUT' } }), null);
  assert.equal(resolveMatrixKeyboardEvent({ key: 'e', ctrlKey: true }), null);
  assert.equal(resolveMatrixKeyboardEvent({ key: 'm', metaKey: true }), null);
  assert.equal(resolveMatrixKeyboardEvent({ key: 'ArrowDown', altKey: true }), null);
  assert.equal(resolveMatrixKeyboardEvent({ key: 'i' }, { disabled: true }), null);
});

test('reduceMatrixKeyboardAction moves active row with clamping and auto-advances on triage', () => {
  const rowIds = ['ev-1', 'ev-2', 'ev-3'];
  let state = { activeIndex: 0, rowIds, autoAdvance: true };

  const upAtTop = reduceMatrixKeyboardAction(state, { type: 'move_up' });
  assert.equal(upAtTop.state.activeIndex, 0);
  assert.equal(upAtTop.movedToIndex, 0);

  const includeFirst = reduceMatrixKeyboardAction(state, { type: 'triage', decision: 'include' });
  assert.deepEqual(includeFirst.triageTarget, {
    evidenceId: 'ev-1',
    decision: 'include',
    index: 0,
  });
  assert.equal(includeFirst.state.activeIndex, 1);
  assert.equal(includeFirst.movedToIndex, 1);
  state = includeFirst.state;

  const excludeSecond = reduceMatrixKeyboardAction(state, { type: 'triage', decision: 'exclude' });
  assert.deepEqual(excludeSecond.triageTarget, {
    evidenceId: 'ev-2',
    decision: 'exclude',
    index: 1,
  });
  assert.equal(excludeSecond.state.activeIndex, 2);
  state = excludeSecond.state;

  const maybeLast = reduceMatrixKeyboardAction(state, { type: 'triage', decision: 'maybe' });
  assert.deepEqual(maybeLast.triageTarget, {
    evidenceId: 'ev-3',
    decision: 'maybe',
    index: 2,
  });
  assert.equal(maybeLast.state.activeIndex, 2);
  assert.equal(maybeLast.movedToIndex, undefined);
});

test('reduceMatrixKeyboardAction preserves active row identity when rows are reordered', () => {
  const synced = reduceMatrixKeyboardAction(
    { activeIndex: 1, rowIds: ['ev-1', 'ev-2', 'ev-3'], autoAdvance: false },
    { type: 'sync_rows', rowIds: ['ev-3', 'ev-1', 'ev-2'] },
  );
  assert.equal(synced.state.activeIndex, 2);
});
