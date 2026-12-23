// The split half as a second editing canvas (docs/design/screen-layout.md, "Split"):
// both halves read one session, so an edit in either shows in both and is one undo
// step; the session commands spell it; and a drag frame that redraws two stages
// stays inside the 4 ms frame budget (W6). The browser smoke (scripts/scenes-smoke.cjs)
// drags on the real page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSampleFont } from '../src/data/sampleFont.js';
import { createSession } from '../src/agent/session.js';
import { runCommand } from '../src/agent/cli.js';
import { registry } from '../src/kernel/index.js';
import { createView } from '../src/canvas/view.js';
import { createStage } from '../src/canvas/render.js';
import { drawHalf, fitHalf, followOrigin, holdPresses, pressPlace, refitHalf, stillFitted } from '../src/canvas/stageHalf.js';
import { sceneContext, sceneEntryAt, sceneFitBox } from '../src/canvas/sceneContext.js';
import { createSelectTool } from '../src/canvas/selectTool.js';
import { createPenTool } from '../src/canvas/penTool.js';
import { masterById, findPoint } from '../src/core/model.js';
import { readFileSync } from 'node:fs';
import { editingInView, sceneById, VIEW_PARTS } from '../src/core/scenes.js';

const BUDGET_MS = 4;
const median = (a) => [...a].sort((x, y) => x - y)[a.length >> 1];

// Just enough SVG for createStage and renderFrame: elements that take attributes, children and markup.
function fakeSvg() {
  const doc = { createElementNS: (_ns, tag) => el(tag) };
  function el(tag) {
    return {
      tag, attrs: {}, children: [], dataset: {}, ownerDocument: doc, innerHTML: '', parent: null,
      setAttribute(k, v) { this.attrs[k] = String(v); },
      appendChild(c) { c.parent = this; this.children.push(c); return c; },
      remove() { if (this.parent) this.parent.children.splice(this.parent.children.indexOf(this), 1); },
    };
  }
  globalThis.document = /** @type {any} */ (doc);
  return el('svg');
}

/** A half as drawHalf reads it, with no pointer tools (they need a window). */
function fakeHalf(name, scene) {
  const view = createView();
  const svg = fakeSvg();
  return { name, scene, view, svg, stage: createStage(/** @type {any} */ (svg), { idPrefix: name === 'main' ? '' : `${name}-` }), select: { ui: { marquee: null, triangle: null } }, pen: { overlay: () => null }, measure: { overlay: () => null }, kept: new Map(), lastScene: null, frameMs: 0 };
}

/** What app.js shares between the halves each frame. */
function sharedParts(s, layer = s.layer) {
  return {
    layer, live: s.live(layer).layer, metrics: masterById(s.font, s.state.master).metrics,
    selection: s.state.selection, agentSelection: false, highlight: new Set(), ghost: null, ghostMoved: null, notes: [],
    contextKey: `${s.state.glyph}|${s.state.master}|${s.font.rev}`, tool: 'select', cuts: null, zones: null, background: null,
  };
}

/** Every keyed element a stage holds for an id, with its attributes. */
function nodeAttrs(stage, id) {
  const out = [];
  const walk = (e) => { for (const c of e.children) { if (c.attrs && (c.attrs.cx !== undefined || c.attrs.x !== undefined)) out.push(c.attrs); walk(c); } };
  walk(stage.groups.nodes);
  return { count: out.length, id };
}

test('the split half takes an editing scene; the focused half changes, and Masters opens where you are', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const r = await runCommand(s, 'scene split masters');
  assert.deepEqual([r.scene, r.split, r.focus], ['letter', 'masters', 'main']);
  assert.ok(editingInView(s.state));
  await runCommand(s, 'scene focus split');
  await runCommand(s, 'scene line "nonv"');
  assert.deepEqual([s.state.scene, s.state.split], ['letter', 'line'], 'the focused split half changes, the main half keeps Letter');
  // Turning the inspector on opens Masters in the focused half; with Masters in a half already, nothing moves.
  s.canvas.setInspect({ on: true });
  assert.deepEqual([s.state.scene, s.state.split], ['letter', 'masters']);
  await runCommand(s, 'scene focus main');
  s.canvas.setInspect(null);
  s.canvas.setInspect({ on: true });
  assert.deepEqual([s.state.scene, s.state.split], ['letter', 'masters'], 'Masters already shows in the split half');
  // The same editing scene in both halves is allowed: a close-up beside the whole glyph.
  await runCommand(s, 'scene split letter');
  assert.deepEqual([s.state.scene, s.state.split], ['letter', 'letter']);
  await runCommand(s, 'scene split off');
  assert.ok(editingInView(s.state));
  await runCommand(s, 'scene proof');
  assert.equal(editingInView(s.state), false);
});

test('two editing halves draw the one model: an edit shows in both and is one undo step', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  await runCommand(s, 'scene split masters');
  const main = fakeHalf('main', () => 'letter');
  const split = fakeHalf('split', () => 'masters');
  for (const h of [main, split]) drawHalf(h, s, sharedParts(s));
  const nodes = (h) => nodeAttrs(h.stage, 'n2').count;
  assert.ok(nodes(main) > 0 && nodes(main) === nodes(split), 'both stages draw the same points of the glyph in view');
  assert.equal(split.stage.groups.nodes.attrs.id, 'split-nodes', 'the second stage has ids of its own');
  assert.equal(main.stage.groups.nodes.attrs.id, 'nodes');
  const before = findPoint(s.layer, 'n2').point.x;
  const depth = s.state.undoStack.length;
  s.tools.edit([{ op: 'moveNodes', args: { ids: ['n2'], dx: 10, dy: 0 } }], { why: 'From the split half' });
  assert.equal(findPoint(s.layer, 'n2').point.x, before + 10);
  assert.equal(s.state.undoStack.length, depth + 1, 'one undo step, whichever half the edit came from');
  // The Masters half's own glyph is the edited layer, and its neighbours are the other masters' layers.
  const ctx = sceneContext(s, 'masters');
  assert.deepEqual(ctx.entries.map((e) => e.master).sort(), s.font.masters.filter((m) => m.id !== s.state.master).map((m) => m.id).sort());
  for (const h of [main, split]) drawHalf(h, s, sharedParts(s));
  assert.equal(main.stage.cache.matrix, split.stage.cache.matrix, 'both views start alike; each zooms on its own');
  s.tools.history('undo');
  assert.equal(findPoint(s.layer, 'n2').point.x, before, 'undo from either half undoes the one step');
});

test('each half fits its own scene, and a click on another master in the Masters half reads that half', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const letter = sceneFitBox(s, 'letter');
  const masters = sceneFitBox(s, 'masters');
  assert.ok(masters.xMax - masters.xMin > letter.xMax - letter.xMin, 'Masters fits every master, Letter one glyph');
  assert.ok(masters.yMin < letter.yMin, 'with room for the master names');
  const other = sceneContext(s, 'masters').entries[0];
  const hit = sceneEntryAt(s, 'masters', { x: other.offset + other.width / 2, y: 100 });
  assert.equal(hit.master, other.master);
  assert.equal(sceneEntryAt(s, 'letter', { x: 10, y: 10 }), null, 'Letter has nothing to switch to');
});

test('a view that is still the fitted one follows its half; one that was zoomed or panned stays (#749)', () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const half = fakeHalf('main', () => 'letter');
  let size = { width: 800, height: 700 };
  half.svg.getBoundingClientRect = () => size;
  const at = () => [half.view.zoom, half.view.tx, half.view.ty];
  refitHalf(half, s, 40);
  assert.deepEqual(at(), [0.6, 100, 600], 'a view never fitted stays');
  fitHalf(half, s, 40);
  const wide = at();
  assert.ok(stillFitted(half));
  refitHalf(half, s, 90);
  assert.deepEqual(at(), wide, 'the same size fits nothing again');
  size = { width: 400, height: 700 };
  refitHalf(half, s, 40);
  const slim = at();
  assert.notDeepEqual(slim, wide);
  fitHalf(half, s, 40);
  assert.deepEqual(at(), slim, 'it is what Fit gives at the new size');
  size = { width: 400, height: 500 };
  refitHalf(half, s, 40);
  const low = at();
  assert.notDeepEqual(low, slim, 'a change of height alone fits it too');
  size = { width: 400, height: 700 };
  half.held = true;
  refitHalf(half, s, 40);
  assert.deepEqual(at(), low, 'a gesture on it holds the view');
  half.held = false;
  refitHalf(half, s, 40);
  assert.deepEqual(at(), slim);
  // The origin moves to another glyph of the line: the view is still the fitted one.
  followOrigin(half, 120);
  assert.equal(half.view.tx, slim[1] + 120);
  assert.ok(stillFitted(half));
  for (const move of [() => half.view.pan(0, 1), () => half.view.pan(7, 0), () => half.view.zoomAt(1.25, 200, 300), () => half.view.fit({ xMin: 0, xMax: 100, yMin: 0, yMax: 100 }, 400, 700, 0)]) {
    fitHalf(half, s, 40);
    move();
    const moved = at();
    followOrigin(half, 0);
    size = { width: size.width + 100, height: 700 };
    refitHalf(half, s, 40);
    assert.deepEqual(at(), moved, `${move} is the person's`);
  }
});

test('a half is held from the first press on it to the last release anywhere, and told once', () => {
  const input = new EventTarget(), page = new EventTarget();
  const send = (to, type, pointerId) => to.dispatchEvent(Object.assign(new Event(type), { pointerId }));
  const ac = new AbortController();
  let releases = 0;
  const presses = holdPresses(input, page, () => { releases++; }, ac.signal);
  send(page, 'pointerup', 1);
  assert.deepEqual([presses.held, releases], [false, 0], 'a press elsewhere is no gesture here');
  send(input, 'pointerdown', 1);
  send(input, 'pointerdown', 2);
  send(page, 'pointerup', 1);
  assert.deepEqual([presses.held, releases], [true, 0], 'a second finger still holds it');
  send(page, 'pointercancel', 2);
  assert.deepEqual([presses.held, releases], [false, 1]);
  ac.abort();
  send(input, 'pointerdown', 3);
  assert.equal(presses.held, false, 'its listeners go with the signal');
});

test('a press whose release was never heard ends with proof that the pointer is up, and with nothing less', () => {
  const input = new EventTarget(), page = new EventTarget();
  const send = (to, type, pointerId, more = {}) => to.dispatchEvent(Object.assign(new Event(type), { pointerId, pointerType: 'mouse', isPrimary: true, buttons: 1, ...more }));
  let releases = 0;
  const presses = holdPresses(input, page, () => { releases++; }, new AbortController().signal);
  const state = () => [presses.held, releases];
  send(input, 'pointerdown', 1);
  // A drag that goes on: moves with the button down, a menu or another window in front, a pen or a second finger elsewhere.
  send(page, 'pointermove', 1);
  send(page, 'contextmenu', 1);
  send(page, 'blur', 1);
  send(page, 'pointermove', 7, { pointerType: 'pen', buttons: 0 });
  send(page, 'pointerdown', 8, { pointerType: 'touch' });
  assert.deepEqual(state(), [true, 0]);
  send(page, 'pointermove', 1, { buttons: 0 });
  assert.deepEqual(state(), [false, 1], 'the mouse moves with no button down');
  send(page, 'pointermove', 1, { buttons: 0 });
  assert.deepEqual(state(), [false, 1], 'told once');
  // A finger or a pen comes back under another id.
  send(input, 'pointerdown', 20, { pointerType: 'touch' });
  send(page, 'pointerdown', 21, { pointerType: 'touch', isPrimary: false });
  assert.deepEqual(state(), [true, 1], 'a second finger is not the first one coming back');
  send(page, 'pointerdown', 22, { pointerType: 'touch' });
  assert.deepEqual(state(), [true, 1], 'a first finger is down again, so the lost one is up, and nothing moves under the new press');
  send(page, 'pointerup', 22, { pointerType: 'touch' });
  assert.deepEqual(state(), [false, 2], 'the end of the new press ends the hold');
  send(page, 'pointerdown', 23, { pointerType: 'touch' });
  assert.equal(presses.held, false, 'with nothing held, a press elsewhere holds nothing');
});

/** A half's Select tool and Pen on a fake stage that can move, hide or change its scene: zoom 0.5, so 20 px are 40 units. */
function pressRig() {
  const kept = { window: globalThis.window, document: globalThis.document };
  const page = new EventTarget(), doc = { documentElement: { dataset: {} }, querySelector: () => null };
  Object.assign(globalThis, { window: page, document: doc });
  const ac = new AbortController();
  const home = { left: 288, top: 44 };
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const now = { rect: home, tool: 'select', clicks: 0 };
  const scene = () => (sceneById(s.state.scene)?.canvas ? s.state.scene : null);
  const input = /** @type {any} */ (Object.assign(new EventTarget(), { ownerDocument: doc, setPointerCapture() {}, getBoundingClientRect: () => now.rect }));
  const place = pressPlace({ input, svg: input, session: s, scene, held: () => presses.held, signal: ac.signal });
  const view = createView({ zoom: 0.5, tx: 100, ty: 500, away: place.away });
  const shared = { session: s, view, input, requestRender() {} };
  const select = createSelectTool({ ...shared, isActive: () => now.tool === 'select', onEmptyClick: () => { now.clicks++; } });
  const pen = createPenTool({ .../** @type {any} */ (shared), isActive: () => now.tool === 'pen' && scene() !== null, signal: ac.signal });
  const presses = holdPresses(input, page, () => {}, ac.signal);
  /** One event at a page point. id: the mouse is 1, a first finger 2, a second 3. */
  const send = (/** @type {string} */ type, /** @type {number} */ x, /** @type {number} */ y, id = 1) => {
    const event = () => Object.assign(new Event(type), { pointerId: id, pointerType: id === 1 ? 'mouse' : 'touch', isPrimary: id < 3, button: 0, buttons: 1, clientX: x, clientY: y });
    input.dispatchEvent(event()); page.dispatchEvent(event());
  };
  return {
    s, now, home, view, pen, send,
    /** Put the stage somewhere and show a scene, with Split on when it says so. */
    go: (/** @type {any} */ rect, /** @type {string} */ to) => { now.rect = rect; s.canvas.setSplit(to === 'split' ? 'letter' : null); if (to !== 'split') s.canvas.setScene(to); },
    /** A font point on the page, with the stage at home. */
    at: (/** @type {number} */ x, /** @type {number} */ y) => { const q = view.toScreen(x, y); return { x: q.x + home.left, y: q.y + home.top }; },
    node: (/** @type {string} */ id) => { const q = /** @type {any} */ (findPoint(s.layer, id)).point; return [q.x, q.y]; },
    dispose: () => { select.dispose(); ac.abort(); Object.assign(globalThis, kept); },
  };
}

/** What can become of a canvas during a drag: where its stage then is, and what its half shows. */
const CANVAS_GOES = {
  'hidden': [{ left: 0, top: 0 }, 'proof'], 'hidden at the page\'s corner': [{ left: 288, top: 44 }, 'proof'],
  'moved': [{ left: 48, top: 44 }, 'letter'], 'moved down': [{ left: 288, top: 90 }, 'letter'],
  'another scene': [{ left: 288, top: 44 }, 'line'], 'split': [{ left: 288, top: 44 }, 'split'],
};

test('a drag ends where it was when its canvas is hidden, moved, split or another scene, whatever comes back (issue #958)', () => {
  for (const [name, [there, scene]] of [['the same canvas', [{ left: 288, top: 44 }, 'letter']], ...Object.entries(CANVAS_GOES)]) for (const back of [false, true]) {
    const where = `${name}${back ? ', then back' : ''}`, follows = name === 'the same canvas';
    const { s, now, home, view, pen, send, go, at, node, dispose } = pressRig();
    try {
      /** Press at a font point, drag 20 px (40 units) right, change the canvas, drag 20 px more, let go. */
      const drag = (/** @type {number} */ fx, /** @type {number} */ fy) => {
        const { x, y } = at(fx, fy);
        send('pointerdown', x, y); send('pointermove', x + 20, y);
        go(there, scene);
        send('pointermove', x + 40, y);
        if (back) { go(home, 'letter'); send('pointermove', x + 40, y); }
        send('pointerup', x + 40, y);
        // Nothing is held any more: a pointer that only hovers is read where it is.
        send('pointermove', x, y);
        assert.equal(view.holding, false, `${where}: a hover after the release`);
        go(home, 'letter');
      };
      const moved = follows ? 80 : 40;
      drag(290, 505);
      assert.deepEqual([...node('n16'), s.state.undoStack.length], [290 + moved, 505, 1], `${where}: a point, as one undo step`);
      drag(20, 620);
      assert.deepEqual([...s.state.selection], [], `${where}: a marquee over nothing selects nothing`);
      send('pointerdown', 398, 292); go(there, scene); send('pointerup', 398, 292); go(home, 'letter');
      assert.equal(now.clicks, follows ? 1 : 0, `${where}: a press on empty canvas is a click where it began`);
      // A press whose release was never heard, then another once the canvas has changed: the new one begins there.
      send('pointerdown', 398, 292); go(there, scene); send('pointerdown', 500, 292);
      assert.equal(view.holding, false, `${where}: the press after a lost release is not held`);
      send('pointerup', 500, 292); go(home, 'letter');
      now.tool = 'pen';
      drag(300, 250);
      const ends = () => /** @type {any[]} */ (pen.overlay()).filter((o) => o.cls === 'pen-handle').map((o) => o.p.x).sort((a, b) => a - b);
      const pulled = pen.pressing ? null : ends();
      assert.deepEqual(pulled, [300 - moved, 300 + moved], `${where}: the Pen's handle`);
      send('pointermove', 900, 90);
      assert.deepEqual(ends(), pulled, `${where}: the Pen lets go of its handle`);
      pen.cancel();
      // The canvas goes before the first move: nothing had moved, so nothing is written.
      now.tool = 'select';
      const font = s.font, [nx, ny] = node('n16'), q = at(nx, ny);
      send('pointerdown', q.x, q.y); go(there, scene); send('pointermove', q.x + 20, q.y);
      if (back) go(home, 'letter');
      send('pointermove', q.x + 40, q.y); send('pointerup', q.x + 40, q.y);
      assert.equal(s.font === font, !follows, `${where}: held still until then`);
    } finally { dispose(); }
  }
});

test('a scene or a split that comes and goes between two moves ends the drag, a stage that moves away and back does not (issue #958)', () => {
  for (const [name, [there, scene]] of Object.entries(CANVAS_GOES)) {
    const { view, home, send, go, at, node, dispose } = pressRig();
    try {
      const { x, y } = at(290, 505);
      send('pointerdown', x, y); send('pointermove', x + 20, y);
      view.pan(20, 0); send('pointermove', x + 40, y);
      assert.equal(view.holding, false, `${name}: the person's own pan`); // it took the drawing along: still 20 px
      go(there, scene); go(home, 'letter');
      send('pointermove', x + 60, y); send('pointerup', x + 60, y);
      assert.deepEqual(node('n16'), [scene === 'letter' ? 370 : 330, 505], name);
    } finally { dispose(); }
  }
});

test('a stage that shifts by less than a pixel is no move, and by a pixel it is (issue #958)', () => {
  for (const [left, top, held] of /** @type {[number, number, boolean][]} */ ([[0.9, 0, false], [-0.9, 0, false], [0, 0.9, false], [1, 0, true], [0, -1, true]])) {
    const { view, home, send, go, at, dispose } = pressRig();
    try {
      const { x, y } = at(290, 505);
      send('pointerdown', x, y);
      go({ left: home.left + left, top: home.top + top }, 'letter');
      send('pointermove', x + 20, y);
      assert.equal(view.holding, held, `${left}, ${top}`);
    } finally { dispose(); }
  }
});

test('a second finger is read where it lands, not where the first one is held (issue #958)', () => {
  for (const [name, [there, scene]] of Object.entries(CANVAS_GOES)) for (const px of [0, 3, 9, 20]) {
    const where = `${name}, after ${px} px`;
    const { s, home, view, send, go, at, node, dispose } = pressRig();
    try {
      const before = s.font, first = at(290, 505), empty = { x: there.left + 300, y: there.top + 60 };
      send('pointerdown', first.x, first.y, 2);
      if (px) send('pointermove', first.x + px, first.y, 2);
      go(there, scene);
      for (let i = 0; i < 2; i++) {
        send('pointerdown', empty.x, empty.y, 3);
        assert.equal(view.holding, false, `${where}: tap ${i + 1}`);
        send('pointerup', empty.x, empty.y, 3);
        assert.deepEqual([...s.state.selection], [], `${where}: tap ${i + 1} on empty canvas selects nothing`);
      }
      send('pointermove', first.x + 30, first.y, 2); send('pointerup', first.x + 30, first.y, 2);
      assert.ok(s.font === before && !s.state.undoStack.length, `${where}: a double tap on empty canvas edits nothing`);
      // The second finger's own drag, begun on the canvas as it is now, stops when that goes; the first finger does not move it on.
      go(home, 'letter');
      const n16 = at(290, 505);
      send('pointerdown', n16.x + 200, n16.y, 2);
      send('pointerdown', n16.x, n16.y, 3); send('pointermove', n16.x + 20, n16.y, 3);
      go(there, scene);
      send('pointermove', n16.x + 260, n16.y, 2); send('pointermove', n16.x + 40, n16.y, 3);
      send('pointerup', n16.x + 40, n16.y, 3); send('pointerup', n16.x + 260, n16.y, 2);
      assert.deepEqual([...node('n16'), s.state.undoStack.length], [330, 505, 1], `${where}: the second finger's drag`);
    } finally { dispose(); }
  }
});

test('a drag frame that redraws two editing halves stays inside the frame budget', () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  s.canvas.setSplit('masters');
  s.canvas.setSelection(['n2']);
  const halves = [fakeHalf('main', () => 'letter'), fakeHalf('split', () => 'masters')];
  let layer = s.layer;
  const times = [];
  for (let i = 0; i < 45; i++) {
    // What a drag does each frame: one op on the layer, then every editing half redraws from it.
    layer = registry.apply(layer, { op: 'moveNodes', args: { ids: ['n2'], dx: i % 2 ? -1 : 1, dy: 0 } }).layer;
    const t0 = performance.now();
    const shared = sharedParts(s, layer);
    for (const h of halves) drawHalf(h, s, shared);
    times.push(performance.now() - t0);
  }
  const ms = median(times.slice(5));
  assert.ok(ms < BUDGET_MS, `two halves took ${ms.toFixed(2)} ms a frame (median), over the ${BUDGET_MS} ms budget`);
});

test('the mark cloud is drawn on a selected anchor in an editing half, and not in the Masters half', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  const r = await runCommand(s, 'edit [{"op":"addAnchor","args":{"name":"top","x":280,"y":560}},{"op":"addAnchor","args":{"name":"_top","x":10,"y":20},"glyph":"v"}] -- Anchors');
  assert.ok(r.applied, JSON.stringify(r));
  const top = s.layer.anchors.find((a) => a.name === 'top');
  s.canvas.setSelection([top.id]);
  const main = fakeHalf('main', () => 'letter');
  const split = fakeHalf('split', () => 'masters');
  for (const h of [main, split]) drawHalf(h, s, sharedParts(s));
  const clouds = (h) => h.stage.groups.context.innerHTML.match(/<path class="context cloud"[^>]*>/g) ?? [];
  assert.equal(clouds(main).length, 1, 'v is drawn once, as a cloud mark');
  assert.match(clouds(main)[0], /transform="translate\(270 540\)"/, 'moved so v\'s _top sits on n\'s top');
  assert.deepEqual(clouds(split), [], 'the Masters scene draws no cloud');
  s.canvas.setSelection([]);
  drawHalf(main, s, sharedParts(s));
  assert.deepEqual(clouds(main), [], 'nothing selected, no cloud');
});

test('the View menu hides parts in both halves: the stage carries data-hide, and hidden anchors are not drawn', async () => {
  const s = createSession({ font: createSampleFont(), glyph: 'n' });
  s.tools.edit([{ op: 'addAnchor', args: { name: 'top', x: 250, y: 600 } }], { why: 'An anchor to hide' });
  await runCommand(s, 'scene split masters');
  const halves = [fakeHalf('main', () => 'letter'), fakeHalf('split', () => 'masters')];
  const draw = () => { for (const h of halves) drawHalf(h, s, sharedParts(s)); };
  const anchorsDrawn = (h) => h.stage.groups.selection.innerHTML.includes('class="anchor');
  draw();
  for (const h of halves) assert.ok(!h.svg.dataset.hide && anchorsDrawn(h), `${h.name}: all shown at first`);
  await runCommand(s, 'scene show nodes off');
  await runCommand(s, 'scene show anchors off');
  draw();
  for (const h of halves) {
    assert.equal(h.svg.dataset.hide, 'nodes anchors', `${h.name}: the stage names the hidden parts for app.css`);
    assert.equal(anchorsDrawn(h), false, `${h.name}: the renderer leaves the anchors out`);
  }
  await runCommand(s, 'scene show nodes on');
  await runCommand(s, 'scene show anchors on');
  draw();
  for (const h of halves) assert.ok(h.svg.dataset.hide === '' && anchorsDrawn(h), `${h.name}: shown again`);
});

test('every view part the renderer does not leave out has a data-hide rule in app.css that names a stage group', () => {
  const css = readFileSync(new URL('../src/app.css', import.meta.url), 'utf8');
  const groups = Object.keys(createStage(/** @type {any} */ (fakeSvg())).groups);
  const byRenderer = new Set(['anchors']); // drawHalf passes anchors: false (the test above)
  for (const { id } of VIEW_PARTS.filter((p) => !byRenderer.has(p.id))) {
    const rules = [...css.matchAll(new RegExp(`\\.stage\\[data-hide~="${id}"\\] ([^,{]+)`, 'g'))].map((m) => m[1].trim());
    assert.ok(rules.length > 0, `app.css hides ${id}`);
    for (const target of rules) {
      const layer = target.match(/^\[data-layer="([^"]+)"\]$/)?.[1];
      if (layer) assert.ok(groups.includes(layer), `${id}: [data-layer="${layer}"] is a group of the stage`);
      else assert.match(target, /^\.outline(-fill|\.live)$/, `${id}: hides the outline's fill`);
    }
  }
  // With the fill hidden, a live treatment's outline is a stroke like the others: one screen pixel at any zoom.
  assert.match(css.match(/\.stage\[data-hide~="fill"\] \.outline\.live \{([^}]*)\}/)?.[1] ?? '', /vector-effect: non-scaling-stroke/);
});
