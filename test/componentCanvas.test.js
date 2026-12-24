// Components on the canvas and in selectors (docs/design/smart-components.md, part 2): the selectors
// component[smart] and component[base=…], hit testing on the drawn outline, and the Select tool's click,
// drag, nudge, Delete and double-click, each through the same operations the agent and the CLI use.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { createProjectStore } from '../src/store/store.js';
import { createMemoryFS } from '../src/store/fs.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { createSampleFont } from '../src/data/sampleFont.js';
import { find, parseSelector } from '../src/select/selector.js';
import { findInPool } from '../src/workers/jobs.js';
import { handleTask } from '../src/workers/tasks.js';
import { createWorkerPool } from '../src/workers/pool.js';
import { hitComponent } from '../src/canvas/hittest.js';
import { createSelectTool } from '../src/canvas/selectTool.js';
import { IS_MAC } from '../src/canvas/keymap.js';
import { drawOutline } from '../src/canvas/render.js';
import { createKeyed } from '../src/canvas/keyed.js';
import { pathToD } from '../src/core/svgpath.js';
import { createView } from '../src/canvas/view.js';
import { infoModel } from '../src/ui/infoModel.js';
import { measureLayer } from '../src/measure/index.js';
import { componentPaths, layerBounds } from '../src/core/model.js';
import { glyphsJSON } from './helpers.js';

const FIX = fileURLToPath(new URL('fixtures/glyphs/GlyphsUnitTestSans3.glyphs', import.meta.url));

async function unitTestSans(glyph = 'h') {
  const store = createProjectStore(createMemoryFS());
  const r = await store.importGlyphs({ bytes: await readFile(FIX), fileName: 'GlyphsUnitTestSans3.glyphs' });
  return createSession({ font: r.font, glyph });
}

/** The sample font with a part _part.bar (a 40 by 500 box at the origin) placed in bar at x 100, plain (not smart). */
function withBar() {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  s.tools.edit([
    { op: 'createGlyph', args: { glyph: '_part.bar' } },
    { op: 'addRectangle', args: { x: 0, y: 0, width: 40, height: 500 } },
    { op: 'createGlyph', args: { glyph: 'bar' } },
    { op: 'addRectangle', args: { x: 300, y: 0, width: 40, height: 40 } },
    { op: 'addComponent', args: { base: '_part.bar', x: 100 } },
  ], { why: 'bar' });
  s.canvas.setGlyph('bar');
  return s;
}

const L = 'm-light', B = 'm-bold';
const offset = (s, glyph = 'bar', mid = L) => s.font.glyphs[glyph].layers[mid].components[0].transform.slice(4, 6);

/** A Select tool on a fake stage, zoom 1, font y 0 at screen y 1000. Events in font units. */
function harness(s, options = {}) {
  globalThis.window ??= /** @type {any} */ (new EventTarget());
  const input = /** @type {any} */ (new EventTarget());
  input.setPointerCapture = () => {};
  input.ownerSVGElement = { getBoundingClientRect: () => ({ left: 0, top: 0 }) };
  const status = [];
  const view = createView({ zoom: 1, tx: 0, ty: 1000 });
  const tool = createSelectTool({ session: s, view, input, requestRender() {}, onStatus: (m) => status.push(m), ...options });
  // A clock the test moves: each press comes a second after the last, so two clicks are a double-click only when asked (quick).
  let clock = 0;
  const realNow = performance.now;
  performance.now = () => clock;
  const pointer = (type, x, y, mods = {}) => { if (type === 'pointerdown') clock += mods.quick ? 100 : 1000; return dispatch(type, x, y, mods); };
  const dispatch = (type, x, y, mods = {}) => input.dispatchEvent(Object.assign(new Event(type), { pointerId: 1, button: 0, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, clientX: x, clientY: 1000 - y, ...mods }));
  const key = (k, mods = {}) => window.dispatchEvent(Object.assign(new Event('keydown'), { key: k, code: k, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, preventDefault() {}, ...mods }));
  const click = (x, y, mods) => { pointer('pointerdown', x, y, mods); pointer('pointerup', x, y, mods); };
  const drag = (x, y, dx, dy, mods) => { pointer('pointerdown', x, y, mods); pointer('pointermove', x + dx / 2, y + dy / 2, mods); pointer('pointermove', x + dx, y + dy, mods); pointer('pointerup', x + dx, y + dy, mods); };
  return { tool, status, click, drag, key, pointer, dispose: () => { tool.dispose(); performance.now = realNow; } };
}

// ------------------------------------------------------------------ selectors

test('component[smart] and component[base=…] find placements by what they place, with component addresses', async () => {
  const s = await unitTestSans();
  const smart = find(s.font, 'all / all >> component[smart]');
  // h (stem, shoulder), m (stem, two shoulders), n (shoulder, stem): 7 smart placements in each of 3 masters.
  assert.equal(smart.count, 21);
  assert.equal(smart.reading, 'smart components in all glyphs, every master');
  assert.ok(smart.ids.includes('h/Light/c1'), 'a component address has no path part');
  const plain = find(s.font, 'all / all >> component:not([smart])');
  assert.deepEqual(Object.keys(plain.byGlyph).sort(), ['Adieresis', 'adieresis']);
  assert.equal(plain.count, 12);
  const stems = find(s.font, 'all / Light >> component[base=_part.stem]');
  assert.deepEqual(stems.ids.sort(), ['h/Light/c1', 'm/Light/c1', 'n/Light/c2']);
  assert.equal(find(s.font, 'all / Light >> component[base!=_part.stem][smart]').count, 4, 'shoulders: one in h, two in m, one in n');
  // The vocabulary's words work as the element: "smart components", "smart parts".
  assert.equal(find(s.font, 'all / Light >> smart components').count, 7);
  assert.equal(find(s.font, 'all / Light >> smart part').count, 7);
  // An address from find is an id every component op takes: moving the found stem moves it.
  const before = s.font.glyphs.h.layers[s.font.masters[0].id].components[0].transform[4];
  s.tools.edit([{ op: 'moveComponent', args: { id: 'h/Light/c1', dx: 15, dy: 0 } }], { glyph: 'h', why: 'move the found stem' });
  assert.equal(s.font.glyphs.h.layers[s.font.masters[0].id].components[0].transform[4], before + 15);
});

test('a predicate that is not [smart] or [base=…] is refused on components, naming the two', () => {
  for (const sel of ['component[turnAngle>80]', 'component[cubic]', 'component:at(bowl)']) {
    assert.throws(() => parseSelector(sel), /does not apply to components/, sel);
  }
  assert.throws(() => parseSelector('component[turnAngle>80]'), /\[smart\].*\[base=NAME\]/s);
});

test('a component find gives the same answer in the worker pool as on the main thread; other selectors send no part list', async () => {
  const s = await unitTestSans();
  const sent = [];
  const factory = () => {
    const w = /** @type {any} */ ({
      postMessage(msg) { sent.push(msg.task); const data = structuredClone(msg); setTimeout(() => w.onmessage({ data: { id: data.id, ok: true, result: handleTask(data.task) } })); },
      terminate() {},
    });
    return w;
  };
  const pool = createWorkerPool({ size: 2, factory });
  for (const sel of ['all / all >> component[smart]', 'all / all >> component:not([smart])', 'all / all >> component[base=dieresis]']) {
    const inPool = await findInPool(pool, s.font, sel);
    assert.deepEqual(inPool.ids.slice().sort(), find(s.font, sel).ids.slice().sort(), sel);
  }
  assert.ok(sent.every((t) => t.smartParts?.includes('_part.stem')), 'a component find sends the smart parts');
  sent.length = 0;
  await findInPool(pool, s.font, 'all / all >> corner[convex]');
  assert.ok(sent.every((t) => !('smartParts' in t)), 'a point selector sends none');
  pool.terminate?.();
});

test('apply and measure refuse a component set, naming the operations that take components', async () => {
  const s = await unitTestSans();
  await s.tools.find('all / all >> component[smart]', { name: '$parts' });
  await assert.rejects(Promise.resolve().then(() => s.tools.apply('inkTrap', '$parts')), /apply works on points.*moveComponent/s);
  await assert.rejects(Promise.resolve().then(() => s.tools.apply('inkTrap', 'all / all >> component[smart]')), /apply works on points.*setComponentValues/s);
  assert.throws(() => s.tools.measure('turnAngle', '$parts'), /measure works on points/);
});

// ------------------------------------------------------------------ hit testing

test('a component is hit inside its drawn ink, interpolated for a smart part, and missed in its counter', async () => {
  const s = await unitTestSans();
  const master = s.font.masters[0].id;
  const drawn = s.live(s.font.glyphs.h.layers[master], master).layer;
  const stem = componentPaths({ ...s.font.glyphs.h.layers[master], components: [s.font.glyphs.h.layers[master].components[0]] }, s.font);
  const b = layerBounds({ paths: stem });
  assert.deepEqual(hitComponent(drawn, { x: (b.xMin + b.xMax) / 2, y: (b.yMin + b.yMax) / 2 }, 1)?.id, 'c1');
  assert.equal(hitComponent(drawn, { x: b.xMin - 200, y: (b.yMin + b.yMax) / 2 }, 1), null);
  // Within rs of the outline counts, just outside it.
  assert.equal(hitComponent(drawn, { x: b.xMin - 3, y: (b.yMin + b.yMax) / 2 }, 4)?.id, 'c1');
  // A placed o: its counter is not its ink.
  const o = createSession({ font: createSampleFont(), glyph: 'n' });
  o.tools.edit([{ op: 'createGlyph', args: { glyph: 'oo' } }, { op: 'addComponent', args: { base: 'o' } }], { why: 'o placed' });
  const layer = o.font.glyphs.oo.layers[L];
  const ob = layerBounds(o.font.glyphs.o.layers[L]);
  const ink = o.live(layer, L).layer;
  assert.equal(hitComponent(ink, { x: (ob.xMin + ob.xMax) / 2, y: (ob.yMin + ob.yMax) / 2 }, 1), null, 'the counter');
  assert.equal(hitComponent(ink, { x: ob.xMin + 5, y: (ob.yMin + ob.yMax) / 2 }, 1)?.id, 'c1', 'the left side of the bowl');
});

// ------------------------------------------------------------------ the Select tool

test('a click selects a component, a drag moves it in the master in view as one undo step, and Escape lets it go', () => {
  const s = withBar();
  const h = harness(s);
  try {
    h.click(120, 250);
    const id = s.layer.components[0].id;
    assert.deepEqual([...s.state.selection], [id]);
    const undo = s.state.undoStack.length;
    h.drag(120, 250, 30, -10);
    assert.deepEqual(offset(s), [130, -10]);
    assert.deepEqual(offset(s, 'bar', B), [100, 0], 'Bold stays: a move is in the master in view');
    assert.equal(s.state.undoStack.length, undo + 1);
    assert.equal(s.state.undoStack.at(-1).label, 'Move component');
    const log = s.state.log.at(-1);
    assert.deepEqual(log.steps, [{ op: 'moveComponent', args: { id, dx: 30, dy: -10 } }], 'no empty moveNodes with only a component selected');
    // The bar's own box at 300 is a point target, not the component.
    h.click(320, 20);
    assert.ok(![...s.state.selection].includes(id));
    h.click(120, 250);
    h.key('Escape');
    assert.equal(s.state.selection.size, 0);
  } finally { h.dispose(); }
});

test('a point beside a component still wins; inside the component it comes before a point\'s wide target', () => {
  const s = withBar();
  const h = harness(s);
  try {
    // A node of the bar's own box at (300, 0): clicking right on it selects the node.
    h.click(300, 0);
    assert.ok([...s.state.selection].every((id) => !id.startsWith('c')) && s.state.selection.size === 1);
    // Put a node 10 units from the component's ink: a click inside the ink picks the component, not that node's 24 px target.
    // The box's node (146, 240) is 8.6 units from the click: inside a point's 12-unit reach, outside its 6-unit grab.
    s.tools.edit([{ op: 'addRectangle', args: { x: 146, y: 240, width: 20, height: 20 } }], { glyph: 'bar', why: 'a box near the bar' });
    h.click(139, 245);
    assert.deepEqual([...s.state.selection], [s.layer.components[0].id]);
  } finally { h.dispose(); }
});

test('a drag moves selected points and components together; arrows nudge them; Shift-click toggles a component', () => {
  const s = withBar();
  const h = harness(s);
  try {
    const id = s.layer.components[0].id;
    const box = s.layer.paths[0].points.find((p) => p.x === 300 && p.y === 0).id;
    h.click(300, 0);
    h.click(120, 250, { shiftKey: true });
    assert.deepEqual(new Set(s.state.selection), new Set([box, id]));
    h.drag(120, 250, 10, 0);
    assert.deepEqual(offset(s), [110, 0]);
    assert.equal(s.layer.paths[0].points.find((p) => p.id === box).x, 310);
    assert.deepEqual(s.state.log.at(-1).steps.map((st) => st.op), ['moveComponent', 'moveNodes']);
    h.key('ArrowUp');
    assert.deepEqual(offset(s), [110, 1]);
    assert.equal(s.layer.paths[0].points.find((p) => p.id === box).y, 1);
    h.key('ArrowRight', { shiftKey: true });
    assert.deepEqual(offset(s), [120, 1]);
    h.click(120, 250, { shiftKey: true });
    assert.deepEqual([...s.state.selection], [box], 'Shift-click takes the component out');
  } finally { h.dispose(); }
});

test('Delete removes selected components in every master; points selected with them are kept and the status says so', () => {
  const s = withBar();
  const h = harness(s);
  try {
    h.click(300, 0);
    h.click(120, 250, { shiftKey: true });
    h.key('Delete');
    assert.equal(s.font.glyphs.bar.layers[L].components, undefined);
    assert.equal(s.font.glyphs.bar.layers[B].components, undefined);
    assert.equal(s.layer.paths[0].points.length, 4, 'the box keeps its nodes');
    assert.match(h.status.at(-1).error, /selected points were kept/);
    assert.equal(s.state.undoStack.at(-1).label, 'Delete component');
  } finally { h.dispose(); }
});

test('Delete says which bound placement can no longer follow, with the points it kept too (issue #970)', () => {
  for (const points of [false, true]) {
    const s = withBar();
    s.tools.edit([
      { op: 'addAnchor', glyph: '_part.bar', args: { name: 'top', x: 20, y: 500 } },
      { op: 'createGlyph', args: { glyph: 'dot' } }, { op: 'addAnchor', args: { name: '_top', x: 0, y: 0 } },
      { op: 'addComponent', glyph: 'bar', args: { base: 'dot' } }], { why: 'Dot' });
    const { id } = s.font.glyphs.bar.layers[L].components.at(-1);
    s.tools.edit([{ op: 'setComponentBinding', glyph: 'bar', args: { id, mode: 'live', anchor: 'top' } }], { why: 'Bind' });
    s.canvas.setGlyph('bar');
    const h = harness(s);
    try {
      h.click(120, 250);
      if (points) h.click(300, 0, { shiftKey: true });
      h.key('Delete');
      const said = h.status.at(-1);
      assert.match(said.error ?? said.warnings.map((w) => w.message).join(' · '), /nothing placed before dot has a top anchor; it stays where it is/, `points selected ${points}`);
      assert.equal(/selected points were kept/.test(said.error), points);
    } finally { h.dispose(); }
  }
});

test('double-click on a component opens its base glyph', () => {
  const s = withBar();
  const h = harness(s);
  try {
    h.click(120, 250);
    h.click(120, 250, { quick: true });
    assert.equal(s.state.glyph, '_part.bar');
  } finally { h.dispose(); }
});

test('a placement that follows an anchor is not dragged: the status says how to free it, and nothing changes', () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  s.tools.edit([
    { op: 'createGlyph', args: { glyph: 'base' } }, { op: 'addRectangle', args: { x: 0, y: 0, width: 400, height: 400 } }, { op: 'addAnchor', args: { name: 'top', x: 200, y: 400 } },
    { op: 'createGlyph', args: { glyph: 'mark' } }, { op: 'addRectangle', args: { x: -20, y: 0, width: 40, height: 40 } }, { op: 'addAnchor', args: { name: '_top', x: 0, y: 0 } },
    { op: 'createGlyph', args: { glyph: 'marked' } }, { op: 'addComponent', args: { base: 'base' } }, { op: 'addComponent', args: { base: 'mark', anchor: 'top' } },
  ], { why: 'a mark on a base' });
  s.canvas.setGlyph('marked');
  const before = glyphsJSON(s.font);
  const h = harness(s);
  try {
    h.click(200, 420);
    assert.equal([...s.state.selection][0], s.layer.components[1].id);
    h.drag(200, 420, 20, 0);
    assert.deepEqual(glyphsJSON(s.font), before);
    assert.ok(h.status.some((m) => /follows the top anchor/.test(m.error ?? '')));
  } finally { h.dispose(); }
});

test('with All masters on, a component drag moves it in every master; a master without that id is skipped and named', () => {
  const s = withBar();
  s.canvas.setAllMasters(true);
  let h = harness(s);
  try {
    h.click(120, 250);
    h.drag(120, 250, 10, 0);
    assert.deepEqual([offset(s), offset(s, 'bar', B)], [[110, 0], [110, 0]]);
  } finally { h.dispose(); }
  // Placement ids are per layer: when Bold's differs, the drag moves it where the id is and says which master it skipped,
  // as any move in all masters does for a point a master lacks.
  const font = structuredClone(s.font);
  font.glyphs.bar.layers[B].components[0].id = 'c99';
  const t = createSession({ font, glyph: 'bar' });
  t.canvas.setAllMasters(true);
  h = harness(t);
  try {
    h.drag(120, 250, 10, 0);
    assert.deepEqual([offset(t), offset(t, 'bar', B)], [[120, 0], [110, 0]]);
    const skipped = h.status.flatMap((m) => m.warnings ?? []).find((w) => w.code === 'skippedMaster');
    assert.match(skipped?.message ?? '', /no component c\d+ on this layer/);
  } finally { h.dispose(); }
});

// ------------------------------------------------------------------ script, info

test('a component drag is a gesture the script replays, and the agent\'s moveComponent gives the same font', async () => {
  const a = withBar();
  const h = harness(a);
  const id = a.layer.components[0].id;
  try { h.click(120, 250); h.drag(120, 250, 30, 0); } finally { h.dispose(); }
  const script = a.scriptText();
  assert.ok(script.includes(`select --ids ${id}`), script);
  assert.ok(script.includes(`gesture [{"op":"moveComponent","args":{"id":"${id}","dx":30,"dy":0}}]`), script);
  const b = withBar();
  await runCommand(b, `edit moveComponent id=${id} dx=30 dy=0 -- Move component`);
  assert.deepEqual(glyphsJSON(b.font), glyphsJSON(a.font));
  // select --ids takes a component id, so the recorded line replays.
  const c = withBar();
  assert.deepEqual(await runCommand(c, `select --ids ${id}`), { selected: 1 });
});

test('the Info panel shows one selected component: base, offset, binding, and that placement\'s sliders alone', async () => {
  const s = await unitTestSans();
  const master = s.font.masters[0].id;
  const layer = s.font.glyphs.h.layers[master];
  const m = infoModel({ font: s.font, glyph: 'h', master, layer, selection: ['c1'], measure: measureLayer });
  assert.equal(m.kind, 'component');
  assert.equal(m.base, '_part.stem');
  assert.equal(m.address, 'h/Light/c1');
  assert.equal(m.smart.length, 1);
  assert.equal(m.smart[0].id, 'c1');
  assert.ok(m.smart[0].axes.length >= 1);
  // Nothing selected keeps the list of every smart placement in the glyph.
  assert.equal(infoModel({ font: s.font, glyph: 'h', master, layer, selection: [], measure: measureLayer }).smart.length, 2);
});

// ------------------------------------------------------------------ review follow-ups

test('measure refuses a component id, by address or from the canvas selection', async () => {
  const s = withBar();
  const id = s.layer.components[0].id;
  assert.throws(() => s.tools.measure('turnAngle', `bar/Light/${id}`), /measure works on points/);
  s.canvas.setSelection([id]);
  assert.throws(() => s.tools.measure('turnAngle'), /measure works on points/);
});

test('the drawn outline of a layer with components is built once, and an unchanged frame writes nothing', () => {
  const s = withBar();
  const a = s.live(s.layer), b = s.live(s.layer);
  assert.equal(a, b, 'the same drawn layer for the same layer and font');
  const group = () => {
    const g = /** @type {any} */ ({ children: [], ownerDocument: null, appendChild(el) { this.children.push(el); } });
    g.ownerDocument = { createElementNS: (_ns, tag) => ({ tag, attrs: {}, setAttribute(k, v) { this.attrs[k] = String(v); }, remove() { g.children.splice(g.children.indexOf(this), 1); } }) };
    return g;
  };
  const gl = group(), go = group();
  const KL = createKeyed(gl), KO = createKeyed(go);
  const id = s.layer.components[0].id;
  drawOutline(KL, KO, s.layer, s.live(s.layer).layer, pathToD, { selection: new Set([id]) });
  const strokes = go.children.filter((el) => el.attrs['data-component'] === id);
  assert.equal(strokes.length, 1, 'one stroke per component path');
  assert.equal(strokes[0].attrs.class, 'outline component selected');
  assert.equal(drawOutline(KL, KO, s.layer, s.live(s.layer).layer, pathToD, { selection: new Set([id]) }), 0, 'a second frame with nothing changed writes nothing');
  drawOutline(KL, KO, s.layer, s.live(s.layer).layer, pathToD, { highlight: new Set([id]) });
  assert.equal(strokes[0].attrs.class, 'outline component found');
});

test('the glyph\'s own segment lying over a component\'s ink wins the click', () => {
  const s = withBar();
  // A line of the glyph's own drawn across the bar's ink at y 250, from x 80 to 160.
  s.tools.edit([{ op: 'addRectangle', args: { x: 80, y: 250, width: 80, height: 100 } }], { glyph: 'bar', why: 'a box over the bar' });
  const h = harness(s);
  try {
    h.click(130, 250);
    assert.ok(![...s.state.selection].some((id) => id.startsWith('c')), [...s.state.selection].join());
    assert.equal(s.state.selection.size, 2, 'the segment\'s two nodes');
  } finally { h.dispose(); }
});

test('Ctrl-Option-arrow keeps curvature for points nudged with a component', () => {
  const s = withBar();
  const h = harness(s);
  try {
    h.click(300, 0);
    h.click(120, 250, { shiftKey: true });
    h.key('ArrowUp', { altKey: true, ctrlKey: true });
    const nudge = s.state.log.at(-1).steps.find((st) => st.op === 'nudgeNodes');
    assert.equal(nudge?.args.preserveCurvature, true, JSON.stringify(s.state.log.at(-1).steps));
  } finally { h.dispose(); }
});

test('the Info panel counts points and components apart when several are selected', () => {
  const s = withBar();
  const id = s.layer.components[0].id;
  const m = infoModel({ font: s.font, glyph: 'bar', master: L, layer: s.layer, selection: [id, s.layer.paths[0].points[0].id], measure: measureLayer });
  assert.deepEqual(m, { kind: 'many', count: 2, components: 1, byAgent: false, size: null });
});

// ------------------------------------------------------------------ Select all, Copy and Paste with another tool in hand

test('with another tool in hand Select all, Copy and Paste work on the outline as with Select, in one undo step', () => {
  const run = (/** @type {any} */ options, picked = false) => {
    const s = createSession({ font: createSampleFont(), glyph: 'n' });
    const h = harness(s, options);
    if (picked) s.canvas.setSelection(s.layer.paths.flatMap((/** @type {any} */ p) => p.points.map((/** @type {any} */ q) => q.id)));
    /** @type {string[]} */
    const taken = [];
    const key = (/** @type {string} */ k) => h.key(k, { metaKey: IS_MAC, ctrlKey: !IS_MAC, preventDefault() { taken.push(k); } });
    const points = () => s.layer.paths.flatMap((/** @type {any} */ p) => p.points).length;
    const before = points(), undo = s.state.undoStack.length;
    try { for (const k of ['a', 'c', 'v']) key(k); } finally { h.dispose(); }
    return { taken: taken.join(''), grew: points() / before, steps: s.state.undoStack.slice(undo).map((/** @type {any} */ u) => u.label), picked: s.state.selection.size / before, layers: JSON.stringify(s.glyph.layers) };
  };
  const select = run({}), other = run({ isActive: () => false });
  assert.deepEqual([select.taken, select.grew, select.picked, select.steps.length], ['acv', 2, 1, 1]);
  assert.deepEqual(other, select);
  assert.equal(run({ shown: () => false }).picked, 0, 'no outline shows, so Select all picks no point out of sight');
  assert.equal(run({ shown: () => false }, true).taken, 'cv', 'Copy and Paste keep to the outline that is selected');
  const clipboard = { copied: null }, had = /** @type {any} */ (globalThis.window).getSelection;
  run({ clipboard });
  /** @type {any} */ (globalThis.window).getSelection = () => Object.assign(['n'], { removeAllRanges() {} });
  try {
    assert.equal(run({ clipboard }, true).taken, 'av', 'text on the page is selected: Copy is the browser’s, Paste the outline’s');
  } finally { /** @type {any} */ (globalThis.window).getSelection = had; }
  const drag = run({ held: () => true });
  assert.deepEqual([drag.taken, drag.grew, drag.steps.length], ['a', 1, 0], 'a press is in progress');
});
