// Copy and paste of an outline on the canvas (#992): each intermediate layer gives and gets its own shape, a selected
// anchor goes with the paths, and what is selected and does not go is said. The runs themselves are in drawing.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from '../src/agent/session.js';
import { createSelectTool } from '../src/canvas/selectTool.js';
import { createView } from '../src/canvas/view.js';
import { IS_MAC } from '../src/canvas/keymap.js';
import { makeLayer, layerInView } from '../src/core/model.js';
import { runsAsSteps, stepsInto } from '../src/core/runs.js';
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
  const t = createSelectTool({ session, view: createView({ zoom: 1, tx: 0, ty: 1000 }), input: /** @type {any} */ (new EventTarget()), requestRender() {}, onEmptyClick() {}, clipboard: { copied: null }, onStatus: (/** @type {any} */ m) => { said.push(m.error); } });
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
    assert.equal(t.press('c'), 'Copy: the selection has a different structure in Light {500} than in Light; make that layer compatible first');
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
    assert.match(said, /^Pasted 1 path into o; the anchor top was left out: the copy has no place for it in Black · addPath did not run in Black: /);
    assert.doesNotMatch(said, /Example/);
    assert.equal(session.font.glyphs.o.layers.L.paths.length, 2);
    assert.deepEqual(anchors(session, 'o').L, []);
  } finally { t.dispose(); }
});

test('an anchor and a height that agree between the masters go to a master added since the copy too, and one deleted since has no say (#1030)', () => {
  const add = { op: 'addMaster', args: { name: 'Black', location: { wght: 900 }, from: 'Bold' } };
  const f = font();
  f.glyphs.s.layers.B.anchors = [{ id: 'a1', name: 'top', x: 100, y: 760 }];
  for (const [fonts, since] of /** @type {[any, any[]][]} */ ([[f, [add]], [font(), [add, { op: 'deleteMaster', args: { master: 'Bold' } }]]])) {
    const t = tool(fonts), { session } = t;
    try {
      t.pick(...t.points(), 'a1');
      t.press('c');
      session.canvas.setGlyph('z');
      for (const step of since) { const { proposal } = session.tools.edit([step], { why: 'since' }); if (proposal) session.tools.commit(proposal); }
      const black = session.font.masters.find((/** @type {any} */ m) => m.name === 'Black').id, { layers } = session.font.glyphs.z;
      const said = t.press('v');
      if (since.length > 1) assert.equal(said, 'Pasted 1 path and the anchor top into z');
      assert.deepEqual(layers.L.paths.length + 1, session.font.glyphs.z.layers.L.paths.length);
      assert.deepEqual(session.font.glyphs.z.layers[black].anchors.map((/** @type {any} */ a) => [a.name, a.x, a.y]), [['top', 100, 760]]);
      if (since.length > 1) assert.equal(stem(session, 'z', black), 60);
    } finally { t.dispose(); }
  }
});

test('where every master copied from is gone, their agreed number still stands for those there are (#1030)', () => {
  const f = font();
  for (const l of [f.glyphs.s.layers.L, f.glyphs.s.layers.B]) l.anchors = [{ id: 'a1', name: 'top', x: 1, y: 700 }];
  // The intermediate layer has another place, so the copy has one for each.
  const { steps } = runsAsSteps(f, f.glyphs.s, ['a1']), now = { ...f, masters: [{ ...f.masters[0], id: 'N', name: 'New' }] };
  const [{ args }] = stepsInto(now, { name: 'x', unicodes: [], layers: { N: drawing('x', 'N', 5) } }, steps).steps;
  assert.deepEqual([args.x.N, args.y.N], [1, 700]);
});

test('a paste into a glyph with no layer for the master in view says so, and changes nothing (#1030)', () => {
  const f = font();
  delete f.glyphs.o.layers.L;
  const t = tool(f), { session } = t;
  try {
    t.pick(...t.points());
    t.press('c');
    session.canvas.setGlyph('o');
    const was = session.font;
    assert.equal(t.press('v'), 'Paste: o has no layer in Light, so nothing was pasted; show a master that it is drawn in');
    assert.equal(session.font, was);
    session.canvas.setMaster('B');
    assert.equal(t.press('v'), 'Pasted 1 path into o');
  } finally { t.dispose(); }
});

test('a script whose acts had an intermediate layer in view replays on that layer (#1030)', async () => {
  const a = createSession({ font: font(), glyph: 's' }), b = createSession({ font: font(), glyph: 's' });
  a.canvas.setMaster('L~i1');
  a.canvas.commitSteps([{ op: 'moveNodes', args: { ids: [a.layer.paths[0].points[0].id], dx: 5, dy: 0 } }], 'Move');
  const lines = a.state.script.map((/** @type {any} */ e) => e.line);
  assert.ok(lines.includes('master Light~i1'), lines.join());
  for (const line of lines) await runCommand(b, line);
  for (const at of ['L', 'B', 'L~i1']) assert.deepEqual(layerInView(b.font.glyphs.s, at), layerInView(a.font.glyphs.s, at), at);
  assert.equal(b.state.master, 'L~i1');
  assert.deepEqual(await runCommand(b, 'master'), { master: 'Light', layer: 'Light~i1' });
  assert.deepEqual(await runCommand(b, 'master bold'), { master: 'Bold' });
  assert.deepEqual(await runCommand(b, 'master light~i1'), { master: 'Light', layer: 'Light~i1' });
  await assert.rejects(runCommand(b, 'master Light~i9'), /No intermediate layer i9 in master Light/);
  await assert.rejects(runCommand(b, 'master Black~i1'), /no master Black~i1\. Masters: Light, Bold/);
  // A master's own name can hold the mark.
  const f = font();
  f.masters[1].name = 'Light~i1';
  const c = createSession({ font: f, glyph: 's' });
  await runCommand(c, 'master Light~i1');
  assert.equal(c.state.master, 'B');
});

test('an anchor that a source lacks and a component are said', () => {
  const f = font();
  delete f.glyphs.s.intermediates.i1.anchors;
  const t = tool(f);
  try {
    t.pick('a1');
    assert.equal(t.press('c'), 'Copy: the anchor top was not copied, as Light {500} has none of that name');
    t.pick(...t.points(), 'a1');
    assert.equal(t.press('c'), 'Copied 1 run from s (1 closed, 0 open); the anchor top was not copied, as Light {500} has none of that name');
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

test('an anchor is paired by its name, whatever its id is in another layer, and read from the layer in view', () => {
  const f = font(), { s } = f.glyphs;
  // Bold lists them the other way round, so its a1 is bottom; and it alone has one more.
  s.layers.B.anchors = [{ id: 'a1', name: 'bottom', x: 10, y: 860 }, { id: 'a2', name: 'top', x: 200, y: 860 }, { id: 'a3', name: 'ogonek', x: 1, y: 1 }];
  for (const [view, id] of [['L', 'a1'], ['B', 'a2'], ['L~i1', 'a1']]) {
    const t = tool(f, view), { session } = t;
    try {
      t.pick(id);
      assert.equal(t.press('c'), 'Copied the anchor top from s', view);
      session.canvas.setGlyph('z');
      t.press('v');
      assert.deepEqual(anchors(session, 'z'), { L: [['top', 100]], B: [['top', 200]], 'L~i1': [['top', 130]] }, view);
      assert.deepEqual(heights(session, 'z', 'top'), [760, 860, 790], view);
    } finally { t.dispose(); }
  }
  const t = tool(f, 'B');
  try {
    t.pick(...t.points(), 'a3');
    assert.equal(t.press('c'), 'Copied 1 run from s (1 closed, 0 open); the anchor ogonek was not copied, as Light has none of that name');
  } finally { t.dispose(); }
});

test('a glyph that is not drawn in a master is pasted into that one too, and a layer of no master is not read', () => {
  const f = font();
  delete f.glyphs.s.layers.B;
  f.glyphs.s.layers.gone = drawing('s', 'gone', 5);
  const t = tool(f), { session } = t;
  try {
    t.pick(...t.points());
    t.press('c');
    session.canvas.setGlyph('z');
    assert.equal(t.press('v'), 'Pasted 1 path into z');
    assert.deepEqual(['L', 'B', 'L~i1'].map((x) => stem(session, 'z', x)), [60, 60, 90]);
  } finally { t.dispose(); }
});

test('a smart layer gets its master\'s shape from a paste, gives none to a copy, and its anchors\' names are taken too', () => {
  const f = font();
  const smart = (/** @type {string} */ name, /** @type {number} */ w, /** @type {any} */ a) => ({ L: [{ ...drawing(name, 'L', w, a), smartId: 's1' }] });
  f.glyphs.s.smartLayers = smart('s', 5, { top: 3 });
  f.glyphs.z.smartLayers = smart('z', 7, { bottom: 3 });
  const t = tool(f), { session } = t;
  try {
    t.pick(...t.points(), 'a1', 'a2');
    t.press('c');
    session.canvas.setGlyph('z');
    assert.equal(t.press('v'), 'Pasted 1 path and the anchor top into z; z already has an anchor named bottom, so that one was left out');
    const [l] = session.font.glyphs.z.smartLayers.L;
    assert.deepEqual([stem(session, 'z', 'L~s1'), l.anchors.map((/** @type {any} */ a) => [a.name, a.x])], [60, [['bottom', 3], ['top', 100]]]);
  } finally { t.dispose(); }
});

test('a master added since the copy gets the path where the masters agree, also beside an intermediate layer that differs', () => {
  const f = font();
  f.glyphs.s.layers.B = drawing('s', 'B', 60);
  const t = tool(f), { session } = t;
  try {
    t.pick(...t.points());
    t.press('c');
    session.canvas.setGlyph('z');
    session.tools.edit([{ op: 'addMaster', args: { name: 'Black', location: { wght: 900 }, from: 'Bold' } }], { why: 'a third master' });
    const black = session.font.masters.find((/** @type {any} */ m) => m.name === 'Black').id;
    assert.equal(t.press('v'), 'Pasted 1 path into z');
    assert.deepEqual(['L', 'B', black, 'L~i1'].map((x) => stem(session, 'z', x)), [60, 60, 60, 90]);
  } finally { t.dispose(); }
});

test('an anchor with no name, and one a layer has twice, stay behind and the path does not', () => {
  const f = font();
  for (const l of [f.glyphs.s.layers.L, f.glyphs.s.layers.B, f.glyphs.s.intermediates.i1]) l.anchors[1].name = '';
  f.glyphs.s.layers.B.anchors.push({ id: 'a3', name: 'top', x: 5, y: 5 });
  const t = tool(f), { session } = t;
  try {
    t.pick(...t.points(), 'a1', 'a2');
    assert.equal(t.press('c'), 'Copied 1 run from s (1 closed, 0 open); the anchor top was not copied, as Bold has more than one of that name; an anchor with no name was not copied');
    session.canvas.setGlyph('z');
    assert.equal(t.press('v'), 'Pasted 1 path into z');
  } finally { t.dispose(); }
});

test('an intermediate layer has a value of its own only where its own master has another', () => {
  const f = font();
  f.designspace.intermediates[0].master = 'B';
  f.glyphs.s.intermediates.i1 = drawing('s', 'B', 60, { top: 200 });
  const [{ args }] = runsAsSteps(f, f.glyphs.s, ['a1']).steps;
  assert.deepEqual(args, { name: 'top', x: { L: 100, B: 200 }, y: { L: 760, B: 860, 'B~i1': 760 } });
});
