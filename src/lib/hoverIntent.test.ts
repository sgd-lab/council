import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createHoverMenuGroupController,
  DEFAULT_HOVER_OPEN_DELAY_MS,
  getSafeTriangleVertices,
  isFineHoverPointer,
  isInSafeTriangleCorridor,
  isPointInTriangle,
} from './hoverIntent';

test('isFineHoverPointer allows mouse with fine hover media and blocks touch/pen', () => {
  assert.equal(isFineHoverPointer('mouse', true), true);
  assert.equal(isFineHoverPointer('mouse', false), false);
  assert.equal(isFineHoverPointer('touch', true), false);
  assert.equal(isFineHoverPointer('pen', true), false);
});

test('isPointInTriangle detects interior and rejects exterior points', () => {
  const a = { x: 100, y: 40 };
  const b = { x: 40, y: 120 };
  const c = { x: 240, y: 120 };
  assert.equal(isPointInTriangle({ x: 120, y: 90 }, a, b, c), true);
  assert.equal(isPointInTriangle({ x: 100, y: 40 }, a, b, c), true);
  assert.equal(isPointInTriangle({ x: 20, y: 50 }, a, b, c), false);
  assert.equal(isPointInTriangle({ x: 260, y: 60 }, a, b, c), false);
});

test('isInSafeTriangleCorridor handles drop-down, drop-up flip, and right submenu geometry', () => {
  // Drop-down popup below trigger
  const dropDownPopup = { left: 100, top: 80, right: 320, bottom: 260 };
  const leaveTop = { x: 120, y: 50 };
  assert.equal(isInSafeTriangleCorridor({ x: 190, y: 72 }, leaveTop, dropDownPopup), true);
  assert.equal(isInSafeTriangleCorridor({ x: 20, y: 55 }, leaveTop, dropDownPopup), false);

  // Drop-up flipped popup above trigger
  const dropUpPopup = { left: 100, top: 40, right: 320, bottom: 200 };
  const leaveBottom = { x: 130, y: 230 };
  const [, v1, v2] = getSafeTriangleVertices(leaveBottom, dropUpPopup, 10);
  assert.equal(v1.y, 210);
  assert.equal(v2.y, 210);
  assert.equal(isInSafeTriangleCorridor({ x: 200, y: 215 }, leaveBottom, dropUpPopup), true);
  assert.equal(isInSafeTriangleCorridor({ x: 30, y: 225 }, leaveBottom, dropUpPopup), false);

  // Right submenu
  const rightSubmenu = { left: 300, top: 100, right: 480, bottom: 260 };
  const leaveLeft = { x: 260, y: 120 };
  assert.equal(isInSafeTriangleCorridor({ x: 285, y: 175 }, leaveLeft, rightSubmenu), true);
  assert.equal(isInSafeTriangleCorridor({ x: 220, y: 175 }, leaveLeft, rightSubmenu), false);
});

test('HoverMenuGroupController provides 110ms initial delay and 0ms horizontal sibling scrub', () => {
  const group = createHoverMenuGroupController();
  assert.equal(group.getOpenDelayMs('tools'), DEFAULT_HOVER_OPEN_DELAY_MS);
  assert.equal(group.getOpenDelayMs('export'), DEFAULT_HOVER_OPEN_DELAY_MS);

  // Hover opens Tools transiently
  group.open('tools');
  assert.equal(group.isOpen('tools'), true);
  assert.equal(group.isPinned('tools'), false);

  // Moving horizontally to Export switches with 0ms delay
  assert.equal(group.getOpenDelayMs('export'), 0);
  group.open('export');
  assert.equal(group.isOpen('export'), true);
  assert.equal(group.isOpen('tools'), false);

  // Click-to-pin locks Export open, second click closes
  assert.equal(group.togglePin('export'), true);
  assert.equal(group.isPinned('export'), true);
  assert.equal(group.togglePin('export'), false);
  assert.equal(group.isOpen('export'), false);
  assert.equal(group.getOpenDelayMs('tools'), DEFAULT_HOVER_OPEN_DELAY_MS);
});
