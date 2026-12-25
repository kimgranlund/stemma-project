// The message over the canvas (src/ui/canvasNote.js) and what Copy and Paste say there when no scene in view has the
// status line (src/canvas/selectTool.js; docs/design/problems-and-diagnostics.md, decision of 23 December 2026).

import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { createView } from '../src/canvas/view.js';
import { createSelectTool } from '../src/canvas/selectTool.js';
import { IS_MAC } from '../src/canvas/keymap.js';
import { mountCanvasNote } from '../src/ui/canvasNote.js';

/** The note on a small stand-in for its markup in index.html; live is whether its region would be read out as the text last changed. */
function noteOnPage() {
  const attrs = new Map(), said = /** @type {string[]} */ ([]);
  let words = '';
  const text = { get textContent() { return words; }, set textContent(t) { words = t; if (t && attrs.get('aria-live') !== 'off') said.push(t); } };
  const note = Object.assign(new EventTarget(), { hidden: true, held: false, querySelector: () => text, contains: () => false, matches() { return this.held; } });
  const host = { firstElementChild: note, setAttribute: (/** @type {string} */ k, /** @type {string} */ v) => attrs.set(k, v), removeAttribute: (/** @type {string} */ k) => attrs.delete(k) };
  const shown = mountCanvasNote({ root: /** @type {any} */ ({ querySelector: () => host, activeElement: null }) });
  const key = (/** @type {string} */ k) => note.dispatchEvent(Object.assign(new Event('keydown'), { key: k }));
  return { ...shown, note, said, live: () => attrs.get('aria-live') !== 'off', close: () => key('Escape'), up: () => (note.hidden ? null : words) };
}

test('a passing message gives way to the one that waits for the person, which comes back unread and still needs a close', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const n = noteOnPage();
    n.show('Kept in originals/');
    n.show('Pasted 1 path into n', { ms: 6000 });
    assert.equal(n.up(), 'Pasted 1 path into n');
    n.show('Pasted 1 path into o', { ms: 6000 });
    n.note.held = true;
    mock.timers.tick(6000);
    assert.equal(n.up(), 'Pasted 1 path into o', 'it stays while the pointer is on it');
    n.note.held = false;
    mock.timers.tick(6000);
    assert.equal(n.up(), 'Kept in originals/', 'the waiting one is back');
    assert.deepEqual(n.said, ['Kept in originals/', 'Pasted 1 path into n', 'Pasted 1 path into o'], 'each is read once');
    mock.timers.tick(60000);
    assert.equal(n.up(), 'Kept in originals/', 'and waits');
    assert.ok(n.live(), 'what comes next is read again');
    n.close();
    assert.equal(n.up(), null);
    n.dispose();
  } finally { mock.timers.reset(); }
});

test('closing a passing message closes only that one; a new waiting one shows at once; another project ends both', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const n = noteOnPage();
    n.show('Kept in originals/');
    n.show('Copied 1 run from n', { ms: 6000 });
    n.close();
    assert.equal(n.up(), 'Kept in originals/');
    n.show('Copied 2 runs from o', { ms: 6000 });
    assert.equal(n.said.at(-1), 'Copied 2 runs from o', 'read, though the waiting one came back just before');
    n.show('This zip holds 1 file');
    assert.equal(n.up(), 'This zip holds 1 file');
    mock.timers.tick(60000);
    assert.equal(n.up(), 'This zip holds 1 file', 'the passing one took its time with it');
    n.show('Copied 1 run from n', { ms: 6000 });
    n.close();
    n.close();
    assert.equal(n.up(), null, 'each close takes one');
    assert.ok(n.live(), 'and the region is on again for the next');
    n.show('This zip holds 1 file');
    n.show('Copied 1 run from n', { ms: 6000 });
    n.show('');
    assert.equal(n.up(), null);
    mock.timers.tick(60000);
    assert.equal(n.up(), null, 'nothing comes back in another project');
    n.show('Copied 1 run from n', { ms: 6000 });
    mock.timers.tick(6000);
    assert.equal(n.up(), null, 'with none waiting, a passing one just goes');
    n.dispose();
  } finally { mock.timers.reset(); }
});

/** A Select tool on the sample font's n, with what it said on the status line and over the canvas. */
function selectTool() {
  globalThis.window ??= /** @type {any} */ (new EventTarget());
  const session = createSession({ font: createSampleFont(), glyph: 'n' });
  const status = /** @type {any[]} */ ([]), told = /** @type {any[]} */ ([]), clipboard = { copied: /** @type {any} */ (null) };
  const tool = createSelectTool({ session, view: createView({ zoom: 1, tx: 0, ty: 1000 }), input: /** @type {any} */ (new EventTarget()), requestRender() {}, onEmptyClick() {}, clipboard, onStatus: (/** @type {any} */ m) => status.push(m), tell: (/** @type {any[]} */ ...a) => told.push(a) });
  const press = (/** @type {string} */ k) => window.dispatchEvent(Object.assign(new Event('keydown'), { key: k, code: `Key${k.toUpperCase()}`, shiftKey: false, altKey: false, metaKey: IS_MAC, ctrlKey: !IS_MAC }));
  const pick = (/** @type {number} */ count = Infinity) => session.canvas.setSelection(session.layer.paths.flatMap((/** @type {any} */ p) => p.points.map((/** @type {any} */ q) => q.id)).slice(0, count));
  const said = () => ({ status: status.splice(0).map((m) => m.error ?? m.warnings.map((/** @type {any} */ w) => w.message).join()), told: told.splice(0) });
  return { session, clipboard, press, pick, said, dispose: () => tool.dispose() };
}

test('Copy and Paste say so over the canvas when no scene in view has the status line, and only there', () => {
  const t = selectTool(), { canvas } = t.session, over = (/** @type {string} */ text) => ({ status: [], told: [[text, { ms: 6000 }]] });
  try {
    for (const [scene, split] of [['proof', null], ['grid', null], ['table', null], ['proof', 'table']]) {
      canvas.setScene(scene);
      if (split) canvas.setSplit(split);
      t.pick();
      const paths = t.session.layer.paths.length;
      t.press('c');
      assert.deepEqual(t.said(), over(`Copied ${paths} ${paths > 1 ? 'runs' : 'run'} from n (${paths} closed, 0 open)`), `${scene} ${split}`);
      t.press('v');
      assert.equal(t.session.layer.paths.length, 2 * paths);
      assert.deepEqual(t.said(), over(`Pasted ${paths} ${paths > 1 ? 'paths' : 'path'} into n`), `${scene} ${split}`);
      t.session.tools.history('undo');
    }
    canvas.setSplit(null);
    for (const [scene, split] of [['letter', null], ['letter', 'proof'], ['proof', 'letter']]) {
      canvas.setScene(scene);
      canvas.setSplit(split);
      t.pick();
      t.press('c');
      t.press('v');
      assert.deepEqual(t.said(), { status: ['Copied 1 run from n (1 closed, 0 open)', 'Pasted 1 path into n'], told: [] }, `${scene} ${split}`);
      t.session.tools.history('undo');
    }
  } finally { t.dispose(); }
});

test('a refused copy or paste, and one with warnings, names the glyph over the canvas; the status line keeps its words', () => {
  const t = selectTool(), { canvas } = t.session;
  const both = (/** @type {() => void} */ act) => ['letter', 'proof'].map((scene) => { canvas.setScene(scene); act(); const s = t.said(); return scene === 'letter' ? s.status[0] : s.told[0]?.[0]; });
  const commit = canvas.commitSteps;
  try {
    const [line, note] = both(() => { t.pick(1); t.press('c'); });
    assert.match(line, /^Copy: \S+ is a (node|handle) with/);
    assert.equal(note, line.replace('Copy:', 'Copy from n:'));
    canvas.setScene('letter');
    t.pick();
    t.press('c');
    t.said();
    canvas.commitSteps = () => { throw new Error('no room\nExample: more'); };
    assert.deepEqual(both(() => t.press('v')), ['Paste: no room', 'Paste into n: no room'], 'without the example, which is for one who types the operation');
    canvas.commitSteps = (/** @type {any[]} */ ...a) => ({ .../** @type {any} */ (commit)(...a), warnings: [{ code: 'x', message: 'kink at n3\nExample: more', ids: [] }] });
    assert.deepEqual(both(() => t.press('v')), ['Pasted 1 path into n · kink at n3', 'Pasted 1 path into n · kink at n3']);
  } finally { canvas.commitSteps = commit; t.dispose(); }
});

test('a paste counts the paths that landed, also where the master in view got none', () => {
  const t = selectTool(), { canvas, tools } = t.session;
  try {
    t.pick();
    t.press('c');
    tools.edit([{ op: 'addMaster', args: { name: 'Black', location: { wght: 900 } } }], { why: 'A master the copy does not have' });
    canvas.setMaster('Black');
    canvas.setScene('grid');
    t.said();
    const had = t.session.layer.paths.length;
    t.press('v');
    assert.equal(t.session.layer.paths.length, had, 'none in Black');
    assert.match(t.said().told[0][0], /^Pasted 1 path into n · addPath did not run in Black/);
  } finally { t.dispose(); }
});
