// The canvas keyboard map (src/canvas/keymap.js) against Glyphs' shortcuts, as compared in the Keyboard shortcuts
// section of docs/design/bezier-editor-spec.md: no DOM, a key event's fields in and a command out, on a Mac and off it.

import test from 'node:test';
import assert from 'node:assert/strict';
import { canvasKey } from '../src/canvas/keymap.js';
import { nextPoint } from '../src/canvas/selectionActions.js';
import { makeLayer } from '../src/core/model.js';

const mac = (e) => canvasKey(e, { mac: true });
const pc = (e) => canvasKey(e, { mac: false });
const key = (k, code, mods = {}) => ({ key: k, code, ...mods });

test('Option shortcuts match by key code on a Mac, where Option changes the character', () => {
  // Cmd-Option-P arrives as "π" on a US Mac layout: matching e.key missed it.
  // Cmd-Option-Shift-O is Glyphs' Remove Overlap in all masters: Stemma's union, which always runs in every master.
  assert.deepEqual(mac(key('Ø', 'KeyO', { metaKey: true, altKey: true, shiftKey: true })), { cmd: 'union' });
  // Cmd-Option-P is Glyphs' Palette: left free (Option-P types "π").
  assert.equal(mac(key('π', 'KeyP', { metaKey: true, altKey: true })), null);
  assert.equal(pc(key('p', 'KeyP', { ctrlKey: true, altKey: true })), null);
  assert.deepEqual(mac(key('∆', 'KeyJ', { altKey: true })), { cmd: 'splitCorner' });
});

test("Correct Path Direction and Tidy Up Paths answer to Glyphs' plain and all-masters spellings", () => {
  for (const altKey of [false, true]) {
    assert.deepEqual(mac(key(altKey ? '‰' : 'R', 'KeyR', { metaKey: true, shiftKey: true, altKey })), { cmd: 'correctDirection' });
    assert.deepEqual(mac(key(altKey ? 'ˇ' : 'T', 'KeyT', { metaKey: true, shiftKey: true, altKey })), { cmd: 'tidyPaths' });
    assert.deepEqual(pc(key('T', 'KeyT', { ctrlKey: true, shiftKey: true, altKey })), { cmd: 'tidyPaths' });
  }
});

test('Cmd-1 to Cmd-9 pick a master; Cmd is Ctrl off the Mac', () => {
  assert.deepEqual(mac(key('1', 'Digit1', { metaKey: true })), { cmd: 'master', index: 0 });
  assert.deepEqual(pc(key('9', 'Digit9', { ctrlKey: true })), { cmd: 'master', index: 8 });
  assert.equal(mac(key('1', 'Digit1', { ctrlKey: true })), null);
  assert.equal(mac(key('0', 'Digit0', { metaKey: true })), null);
});

test('arrow keys nudge 1, 10 with Shift, 100 with Cmd; Ctrl-Option keeps curvature; Cmd-Option arrows stay with the browser on a Mac', () => {
  assert.deepEqual(mac(key('ArrowLeft', 'ArrowLeft')), { cmd: 'nudge', dx: -1, dy: 0, keepCurvature: false });
  assert.deepEqual(mac(key('ArrowUp', 'ArrowUp', { shiftKey: true })), { cmd: 'nudge', dx: 0, dy: 10, keepCurvature: false });
  assert.deepEqual(mac(key('ArrowDown', 'ArrowDown', { metaKey: true })), { cmd: 'nudge', dx: 0, dy: -100, keepCurvature: false });
  assert.deepEqual(mac(key('ArrowRight', 'ArrowRight', { ctrlKey: true, altKey: true })), { cmd: 'nudge', dx: 1, dy: 0, keepCurvature: true });
  assert.equal(mac(key('ArrowRight', 'ArrowRight', { metaKey: true, altKey: true })), null);
  assert.deepEqual(pc(key('ArrowRight', 'ArrowRight', { ctrlKey: true, altKey: true })), { cmd: 'nudge', dx: 1, dy: 0, keepCurvature: true });
});

test('Return toggles the node type and Option-Shift-Return makes it super-smooth; Delete keeps paths closed, Shift breaks', () => {
  assert.deepEqual(mac(key('Enter', 'Enter')), { cmd: 'nodeType', type: 'toggle' });
  assert.deepEqual(mac(key('Enter', 'Enter', { altKey: true, shiftKey: true })), { cmd: 'nodeType', type: 'g2' });
  assert.deepEqual(mac(key('Backspace', 'Backspace')), { cmd: 'delete', breakPath: false, handlesOnly: false });
  assert.deepEqual(mac(key('Backspace', 'Backspace', { shiftKey: true })), { cmd: 'delete', breakPath: true, handlesOnly: false });
  assert.deepEqual(mac(key('Delete', 'Delete', { metaKey: true })), { cmd: 'delete', breakPath: false, handlesOnly: true });
});

test('the rest of the map: undo, redo, copy, paste, union, select all, Tab, Escape and the cut mode', () => {
  assert.deepEqual(mac(key('z', 'KeyZ', { metaKey: true })), { cmd: 'undo' });
  assert.deepEqual(mac(key('z', 'KeyZ', { metaKey: true, shiftKey: true })), { cmd: 'redo' });
  assert.deepEqual(mac(key('c', 'KeyC', { metaKey: true })), { cmd: 'copy' });
  assert.deepEqual(mac(key('v', 'KeyV', { metaKey: true })), { cmd: 'paste' });
  assert.deepEqual(mac(key('O', 'KeyO', { metaKey: true, shiftKey: true })), { cmd: 'union' });
  assert.deepEqual(mac(key('a', 'KeyA', { metaKey: true })), { cmd: 'selectAll' });
  assert.deepEqual(mac(key('Tab', 'Tab', { shiftKey: true })), { cmd: 'nextPoint', dir: -1 });
  assert.deepEqual(mac(key('å', 'KeyA', { metaKey: true, altKey: true })), { cmd: 'deselectAll' });
  assert.deepEqual(mac(key('Escape', 'Escape')), { cmd: 'escape' });
  assert.deepEqual(mac(key('j', 'KeyJ')), { cmd: 'cutMode' });
  // Plain letters are tool keys (V, P, L), read by the page, not by this map.
  assert.equal(mac(key('v', 'KeyV')), null);
});

test('Tab steps through every point of the path, handles included, as the Handbook says; Shift-Tab goes back', () => {
  const layer = makeLayer('n', 'm1', 300, [{ closed: true, points: [[0, 0], [0, 50, 'o'], [50, 100, 'o'], [100, 100], [100, 0]] }]);
  const ids = layer.paths[0].points.map((q) => q.id);
  assert.equal(nextPoint(layer, new Set([ids[0]]), 1), ids[1]);
  assert.equal(nextPoint(layer, new Set([ids[1]]), 1), ids[2]);
  assert.equal(nextPoint(layer, new Set([ids[0]]), -1), ids.at(-1));
  assert.equal(nextPoint(layer, new Set(), 1), ids[0]);
  assert.equal(nextPoint(layer, new Set(ids.slice(0, 2)), -1), ids.at(-1));
});

test('Tab with several points selected steps along their own path, not the first path (review of #230)', () => {
  const layer = makeLayer('o', 'm1', 300, [
    { closed: true, points: [[0, 0], [0, 100], [100, 100]] },
    { closed: true, points: [[10, 10], [10, 50, 'o'], [50, 90, 'o'], [90, 90]] },
  ]);
  const ids = layer.paths[1].points.map((q) => q.id);
  assert.equal(nextPoint(layer, new Set([ids[0], ids[1]]), 1), ids[1]);
  assert.equal(nextPoint(layer, new Set([ids[2], ids[3]]), 1), ids[3]);
});

test('Cmd-Shift-O and Cmd-Option-A follow the letter without Option, so other layouts keep them (review of #230)', () => {
  // Dvorak: the key that types o sends KeyS, and the key at KeyO types r.
  assert.deepEqual(mac(key('O', 'KeyS', { metaKey: true, shiftKey: true })), { cmd: 'union' });
  assert.notDeepEqual(mac(key('R', 'KeyO', { metaKey: true, shiftKey: true })), { cmd: 'union' });
  // US Mac: Option-A types å, so the key code still finds it.
  assert.deepEqual(mac(key('å', 'KeyA', { metaKey: true, altKey: true })), { cmd: 'deselectAll' });
});
