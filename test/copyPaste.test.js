// Copy and paste of an outline on the canvas (#992): each intermediate layer gives and gets its own shape, a selected
// anchor goes with the paths, and what is selected and does not go is said. The runs themselves are in drawing.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from '../src/agent/session.js';
import { createSelectTool } from '../src/canvas/selectTool.js';
import { createView } from '../src/canvas/view.js';
import { IS_MAC } from '../src/canvas/keymap.js';
import { makeLayer, layerInView } from '../src/core/model.js';
import { runsAsSteps } from '../src/core/runs.js';
import { runCommand } from '../src/agent/cli.js';

const metrics = { ascender: 750, capHeight: 700, xHeight: 500, baseline: 0, descender: -250 };
const rect = (/** @type {number} */ w) => /** @type {any} */ ({ closed: true, points: [[50, 0], [50 + w, 0], [50 + w, 500], [50, 500]] });
/** @param {string} name @param {string} m @param {number} w @param {Record<string, number>} [anchors] name -> x */
const drawing = (name, m, w, anchors = {}) => ({ ...makeLayer(name, m, 600, [rect(w)]), ...(Object.keys(anchors).length ? { anchors: Object.entries(anchors).map(([n, x], i) => ({ id: `a${i + 1}`, name: n, x, y: 700 + w })) } : {}) });

/** Light and Bold; s and z have the intermediate layer i1, o has none. The stems are 60, 90 and 160 wide in s. */
function font() {
  const glyph = (/** @type {string} */ name, /** @type {number[]} */ [light, bold, mid], /** @type {Record<string, number>[]} */ anchors = []) => ({
    name, unicodes: [], layers: { L: drawing(name, 'L', light, anchors[0]), B: drawing(name, 'B', bold, anchors[1]) }, ...(mid ? { intermediates: { i1: drawing(name, 'L', mid, anchors[2]) } } : {}),
  });
  return /** @type {any} */ ({
    familyName: 'Brace', unitsPerEm: 1000, rev: 0, defaultMaster: 'L',
    masters: [{ id: 'L', name: 'Light', location: { wght: 300 }, metrics }, { id: 'B', name: 'Bold', location: { wght: 700 }, metrics }],
    designspace: { axes: [{ id: 'axis1', tag: 'wght', name: 'Weight', minimum: 300, default: 300, maximum: 700, inner: '' }], instances: [], extra: [], extraSources: [], intermediates: [{ id: 'i1', name: '{500}', master: 'L', location: { wght: 500 } }] },
    glyphs: { s: glyph('s', [60, 160, 90], [{ top: 100, bottom: 10 }, { top: 200, bottom: 10 }, { top: 130, bottom: 10 }]), z: glyph('z', [20, 40, 30]), o: glyph('o', [20, 40]), t: glyph('t', [20, 40], [{ top: 1 }, { top: 1 }]) },
  });
}

/** A Select tool on s, and the keys. */
function tool(f = font(), master = 'L') {
  globalThis.window ??= /** @type {any} */ (new EventTarget());
  const session = createSession({ font: f, glyph: 's' }), said = /** @type {string[]} */ ([]);
  session.canvas.setMaster(master);
  const t = createSelectTool({ session, view: createView({ zoom: 1, tx: 0, ty: 1000 }), input: /** @type {any} */ (new EventTarget()), requestRender() {}, onEmptyClick() {}, clipboard: { copied: null }, onStatus: (/** @type {any} */ m) => said.push([m.error, ...(m.warnings ?? []).map((/** @type {any} */ w) => w.message)].filter(Boolean).join(' · ')) });
  const press = (/** @type {string} */ k) => { said.length = 0; window.dispatchEvent(Object.assign(new Event('keydown'), { key: k, code: `Key${k.toUpperCase()}`, shiftKey: false, altKey: false, metaKey: IS_MAC, ctrlKey: !IS_MAC })); return said.join(' | '); };
  const points = () => session.layer.paths[0].points.map((/** @type {any} */ p) => p.id);
  return { session, press, points, pick: (/** @type {string[]} */ ...ids) => session.canvas.setSelection(ids), dispose: () => t.dispose() };
}
/** The width of a layer's last path. @param {any} session @param {string} glyph @param {string} target */
const stem = (session, glyph, target) => { const xs = layerInView(session.font.glyphs[glyph], target)?.paths.at(-1)?.points.map((p) => p.x) ?? []; return Math.max(...xs) - Math.min(...xs); };
/** The height of every anchor of a name, by layer. @param {any} session @param {string} glyph @param {string} name */
const heights = (session, glyph, name) => ['L', 'B', 'L~i1'].map((t) => layerInView(session.font.glyphs[glyph], t)?.anchors?.find((a) => a.name === name)?.y);
/** Every anchor of a glyph, by layer. @param {any} session @param {string} glyph */
const anchors = (session, glyph) => Object.fromEntries(['L', 'B', 'L~i1'].map((t) => [t, (layerInView(session.font.glyphs[glyph], t)?.anchors ?? []).map((a) => [a.name, a.x])]));

test('each source gets its own shape from a paste, an intermediate layer among them, whichever was in view', async () => {
  for (const from of ['L', 'B', 'L~i1']) for (const into of ['L', 'L~i1']) {
    const t = tool(font(), from), { session } = t;
    try {
      t.pick(...t.points());
      assert.equal(t.press('c'), 'Copied 1 run from s (1 closed, 0 open)');
      session.canvas.setGlyph('z');
      session.canvas.setMaster(into);
      assert.equal(t.press('v'), 'Pasted 1 path into z');
      assert.deepEqual(['L', 'B', 'L~i1'].map((x) => stem(session, 'z', x)), [60, 160, 90], `${from} into ${into}`);
      // The script's line gives the same font.
      const line = session.state.script.map((/** @type {any} */ e) => e.line).find((/** @type {string} */ l) => l.startsWith('gesture ')) ?? '';
      const again = createSession({ font: font(), glyph: 'z' });
      await runCommand(again, line);
      assert.deepEqual(['L', 'B', 'L~i1'].map((x) => stem(again, 'z', x)), [60, 160, 90], line);
    } finally { t.dispose(); }
  }
});

test('a glyph with an intermediate layer the copied one has not gets its master\'s shape there, and one without takes the masters\'', () => {
  const t = tool(), { session } = t;
  try {
    t.pick(...t.points());
    t.press('c');
    session.canvas.setGlyph('o');
    t.press('v');
    assert.deepEqual([stem(session, 'o', 'L'), stem(session, 'o', 'B'), session.font.glyphs.o.intermediates], [60, 160, undefined]);
    t.pick(...session.layer.paths.at(-1).points.map((/** @type {any} */ p) => p.id));
    t.press('c');
    session.canvas.setGlyph('z');
    t.press('v');
    assert.deepEqual(['L', 'B', 'L~i1'].map((x) => stem(session, 'z', x)), [60, 160, 60]);
  } finally { t.dispose(); }
});

test('an intermediate layer whose selected run is another one stops the copy, by its name, as a master does', () => {
  const f = font();
  f.glyphs.s.intermediates.i1.paths[0].points.pop();
  const t = tool(f);
  try {
    t.pick(...t.points());
    assert.match(t.press('c'), /^Copy: the selection has a different structure in Light \{500\} than in Light;/);
  } finally { t.dispose(); }
});

test('selected anchors are copied with the paths and alone, each source\'s own place, and the paste is selected', () => {
  const t = tool(), { session } = t, all = { L: [['top', 100]], B: [['top', 200]], 'L~i1': [['top', 130]] };
  try {
    t.pick(...t.points(), 'a1');
    assert.equal(t.press('c'), 'Copied 1 run and the anchor top from s (1 closed, 0 open)');
    session.canvas.setGlyph('z');
    const undo = session.state.undoStack.length;
    assert.equal(t.press('v'), 'Pasted 1 path and the anchor top into z');
    assert.deepEqual(anchors(session, 'z'), all);
    assert.deepEqual(heights(session, 'z', 'top'), [760, 860, 790]);
    assert.equal(session.state.undoStack.length, undo + 1);
    assert.deepEqual([...session.state.selection].sort(), [...session.layer.paths.at(-1).points.map((/** @type {any} */ p) => p.id), session.layer.anchors[0].id].sort());
    session.canvas.setGlyph('s');
    t.pick('a1', 'a2');
    assert.equal(t.press('c'), 'Copied the anchors top and bottom from s');
    session.canvas.setGlyph('o');
    assert.equal(t.press('v'), 'Pasted the anchors top and bottom into o');
    assert.deepEqual(anchors(session, 'o'), { L: [['top', 100], ['bottom', 10]], B: [['top', 200], ['bottom', 10]], 'L~i1': [] });
    assert.equal(session.font.glyphs.o.layers.L.paths.length, 1);
  } finally { t.dispose(); }
});

test('an anchor whose name is taken stays behind and is named; the rest is pasted', () => {
  const t = tool(), { session } = t;
  try {
    t.pick(...t.points(), 'a1', 'a2');
    t.press('c');
    session.canvas.setGlyph('t');
    assert.equal(t.press('v'), 'Pasted 1 path and the anchor bottom into t; t already has an anchor named top, so that one was left out');
    assert.deepEqual(anchors(session, 't').L, [['top', 1], ['bottom', 10]]);
    assert.deepEqual([...session.state.selection].filter((id) => id.startsWith('a')), [session.layer.anchors[1].id], 'the anchor that was there is not selected');
    const undo = session.state.undoStack.length;
    session.canvas.setGlyph('s');
    t.pick('a1');
    t.press('c');
    assert.equal(t.press('v'), 'Paste: nothing was pasted: s already has an anchor named top, so that one was left out');
    assert.equal(session.state.undoStack.length, undo);
  } finally { t.dispose(); }
  // Taken in an intermediate layer only: addAnchor would stop there, and the path would not land.
  const f = font();
  f.glyphs.z.intermediates.i1.anchors = [{ id: 'a1', name: 'top', x: 5, y: 5 }];
  const u = tool(f);
  try {
    u.pick(...u.points(), 'a1');
    u.press('c');
    u.session.canvas.setGlyph('z');
    assert.equal(u.press('v'), 'Pasted 1 path into z; z already has an anchor named top, so that one was left out');
  } finally { u.dispose(); }
});

test('a master added since the copy leaves the anchor behind and not the paths', () => {
  const t = tool(), { session } = t;
  try {
    t.pick(...t.points(), 'a1');
    t.press('c');
    session.canvas.setGlyph('o');
    session.tools.edit([{ op: 'addMaster', args: { name: 'Black', location: { wght: 900 }, from: 'Bold' } }], { why: 'a third master' });
    const said = t.press('v');
    assert.match(said, /the anchor top was left out: the copy has no place for it in Black$/);
    assert.equal(session.font.glyphs.o.layers.L.paths.length, 2);
    assert.deepEqual(anchors(session, 'o').L, []);
  } finally { t.dispose(); }
});

test('an anchor that a source lacks and a component are said', () => {
  const f = font();
  delete f.glyphs.s.intermediates.i1.anchors;
  const t = tool(f);
  try {
    t.pick('a1');
    assert.equal(t.press('c'), 'Copy: the anchor top is not in Light {500}; add it there first');
  } finally { t.dispose(); }
  const g = font();
  for (const l of [g.glyphs.s.layers.L, g.glyphs.s.layers.B, g.glyphs.s.intermediates.i1]) l.components = [{ id: 'c1', base: 'o', transform: [1, 0, 0, 1, 0, 0] }];
  const u = tool(g);
  try {
    u.pick(...u.points(), 'c1');
    assert.equal(u.press('c'), 'Copied 1 run from s (1 closed, 0 open); the selected component was not copied');
    u.pick('c1');
    assert.equal(u.press('c'), 'Copy: nothing to copy: select whole paths, two or more neighbouring nodes, or anchors');
  } finally { u.dispose(); }
});

test('an offset moves the paths and the anchors alike', () => {
  const f = font(), { steps } = runsAsSteps(f, f.glyphs.s, ['a1'], { dx: 5, dy: 7 });
  assert.deepEqual(steps, [{ op: 'addAnchor', args: { name: 'top', x: { L: 105, B: 205, 'L~i1': 135 }, y: { L: 767, B: 867, 'L~i1': 797 } } }]);
});
