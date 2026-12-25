// The place an edit belongs, which the canvas and the panels keep while a drag or a typed value is open (#969).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from '../src/agent/session.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { editPlace, nameAt, samePlace } from '../src/core/editPlace.js';

test('a place is a glyph and master of one open font: a rename keeps it, and another view, a delete or an open does not', () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' }), at = editPlace(s), run = (/** @type {string} */ op, /** @type {any} */ args) => s.tools.edit([{ op, args }]);
  const here = () => [samePlace(at, editPlace(s)), nameAt(s, at)];
  assert.deepEqual(here(), [true, 'n']);
  run('renameGlyph', { glyph: 'n', to: 'en' });
  assert.deepEqual(here(), [true, 'en']);
  s.state.master = 'm-bold';
  assert.deepEqual(here(), [false, 'en']);
  s.state.master = at.master;
  s.state.glyph = 'o';
  assert.deepEqual(here(), [false, 'en']);
  s.state.glyph = 'en';
  // An open puts another list in place of the undo list, which can hold the same glyph.
  const { undoStack } = s.state;
  s.state.undoStack = [];
  assert.deepEqual(here(), [false, null]);
  s.state.undoStack = undoStack;
  s.state.glyph = 'o';
  run('deleteGlyph', { glyph: 'en' });
  assert.deepEqual(here(), [false, null]);
});
