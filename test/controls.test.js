// The keyboard of the chrome's controls (src/ui/controls.js, docs/design/ui-components.md): where an arrow key, Home
// or End moves focus among a group's items. The elements themselves are driven in a browser by scripts/controls-smoke.cjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextIndex, modified, restoresMark } from '../src/ui/controls.js';

test('arrow keys move one item and wrap; Home and End go to the ends', () => {
  assert.equal(nextIndex('ArrowRight', 0, 3), 1);
  assert.equal(nextIndex('ArrowRight', 2, 3), 0);
  assert.equal(nextIndex('ArrowLeft', 0, 3), 2);
  assert.equal(nextIndex('Home', 2, 3), 0);
  assert.equal(nextIndex('End', 0, 3), 2);
});

test('the orientation decides which arrows move, and other keys do not', () => {
  assert.equal(nextIndex('ArrowDown', 0, 3), null);
  assert.equal(nextIndex('ArrowDown', 0, 3, 'vertical'), 1);
  assert.equal(nextIndex('ArrowUp', 0, 3, 'vertical'), 2);
  assert.equal(nextIndex('ArrowRight', 0, 3, 'vertical'), null);
  assert.equal(nextIndex('a', 0, 3), null);
  assert.equal(nextIndex('Enter', 0, 3), null);
});

test('from no item, forward goes to the first and back to the last; an empty group never moves', () => {
  assert.equal(nextIndex('ArrowRight', -1, 3), 0);
  assert.equal(nextIndex('ArrowLeft', -1, 3), 2);
  assert.equal(nextIndex('Home', 0, 0), null);
});

test('a modified key is never a move between items (issue #396)', () => {
  assert.equal(modified({ altKey: true }), true);
  assert.equal(modified({ ctrlKey: true }), true);
  assert.equal(modified({ metaKey: true }), true);
  assert.equal(modified({ shiftKey: true }), false);
  assert.equal(modified({}), false);
});

test('focus handed back after a key that moves no focus keeps its pointer mark; a Tab or an arrow stamps afresh (issue #396)', () => {
  // Click a tool, Ctrl-K, Escape: the tool comes back as it left, clicked.
  assert.equal(restoresMark({ returning: true, lastInput: 'keyboard', lastKey: 'Escape' }), true);
  assert.equal(restoresMark({ returning: true, lastInput: 'keyboard', lastKey: 'Enter' }), true);
  // Negative controls: a key that chooses where focus goes, a click, or another control than the one that left.
  for (const lastKey of ['Tab', 'ArrowRight', 'ArrowDown', 'Home', 'End']) assert.equal(restoresMark({ returning: true, lastInput: 'keyboard', lastKey }), false, lastKey);
  assert.equal(restoresMark({ returning: true, lastInput: 'pointer', lastKey: 'Escape' }), false);
  assert.equal(restoresMark({ returning: false, lastInput: 'keyboard', lastKey: 'Escape' }), false);
});
